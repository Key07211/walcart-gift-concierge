// Headless Chrome through the DevTools protocol, for the static showcase recorder. Writes only into the given folder.
// CHROME_PATH names the browser when it is not in the usual Windows place.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function startChrome({ out, port, width = 1280, height = 900, keepProfile = false }) {
  // Chrome needs an absolute profile folder that exists (a relative one makes it show an error dialog instead).
  out = path.resolve(out);
  fs.mkdirSync(out, { recursive: true });
  const profile = path.join(out, `profile-${port}`);
  if (!keepProfile) fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "about:blank"], { stdio: "ignore" });
  let target = null;
  for (let i = 0; i < 40 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page"); } catch {} }
  if (!target) { chrome.kill(); throw new Error("Chrome did not start"); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let nextId = 0; const waiting = new Map(), handlers = new Map(), errors = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else handlers.get(m.method)?.(m.params); };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++nextId; waiting.set(id, m => m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async expression => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(`page error: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  };
  const waitFor = async (expr, timeout = 20000, label = expr) => { const until = Date.now() + timeout; while (Date.now() < until) { if (await ev(`Boolean(${expr})`)) return true; await sleep(40); } throw new Error("timed out: " + label); };
  const shot = async name => { const { data } = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(out, name), Buffer.from(data, "base64")); };
  const click = async (expr, { scroll = true } = {}) => {
    if (scroll) { const ok = await ev(`(() => { const el = ${expr}; if (!el) return false; el.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`); if (!ok) throw new Error("not found: " + expr); await sleep(300); }
    const p = await ev(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!p) throw new Error("not found: " + expr);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await sleep(40);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
    return p;
  };
  handlers.set("Runtime.exceptionThrown", p => errors.push("exception: " + (p.exceptionDetails.exception?.description ?? p.exceptionDetails.text)));
  handlers.set("Runtime.consoleAPICalled", p => { if (p.type === "error") errors.push("console.error: " + p.args.map(a => a.value ?? a.description).join(" ")); });
  handlers.set("Log.entryAdded", p => { if (p.entry.level === "error") errors.push("log: " + p.entry.text + " " + (p.entry.url ?? "")); });
  await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const close = async () => { await send("Browser.close").catch(() => {}); ws.close(); setTimeout(() => chrome.kill(), 300); };
  return { send, ev, waitFor, shot, click, errors, handlers, close };
}
export const q = s => `document.querySelector(${JSON.stringify(s)})`;
export async function signIn(b, base, name) {
  await b.send("Page.navigate", { url: `${base}/#/gifts` });
  await sleep(1500);
  const login = await b.ev(`fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: ${JSON.stringify(name)} }) }).then(r => r.json())`);
  await b.send("Page.reload");
  await b.waitFor(q("#card-rail .rail-item"), 20000);
  await sleep(1000);
  return login.user.id;
}
export async function go(b, hash, ready) { await b.ev(`location.hash = ${JSON.stringify(hash)}`); await b.waitFor(ready, 20000, hash); await sleep(700); }
