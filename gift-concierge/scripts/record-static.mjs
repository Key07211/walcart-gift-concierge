// npm run static:record
// Makes static/demo-data.js, the data the static showcase plays from (see static/static-api.js and scripts/build-static.mjs).
// It starts this app on its own port with an empty database, signs in as "Guest", plays the three stories to their end
// in headless Chrome and keeps what the page and the server said to each other. Needs the Walmart settings in .env (the
// home page's products come from the API), data/story-runs.json and Chrome. No Claude call and no email.
//
// The file it writes holds Walmart product data (names, prices, ratings, picture links) as recorded on that day.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startChrome, sleep, q, signIn, go } from "./static/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORK = path.join(ROOT, ".static-rec"), OUT = path.join(ROOT, "static", "demo-data.js");
const DAY = process.env.TODAY || new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const PORT = 8796, base = `http://127.0.0.1:${PORT}`;
const STORIES = ["maya", "michael", "david"];

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const server = spawn(process.execPath, ["server/index.mjs"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, PORT: String(PORT), DB_FILE: path.join(WORK, "rec.sqlite"), TODAY: DAY, HOME_QR: "0", PUBLIC_MODE: "", AUTO_LOGIN_NAME: "", DB_BACKUP_BUCKET: "", INTAKE_DEFAULTS: "" } });
let serverLog = "";
server.stdout.on("data", d => { serverLog += d; });
server.stderr.on("data", d => { serverLog += d; });
let b = null;
try {
  for (let i = 0; ; i++) { await sleep(250); try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* not up yet */ } if (i > 60) throw new Error("the server did not start\n" + serverLog); }
  b = await startChrome({ out: WORK, port: 9346, width: 1440, height: 900 });

  // Every /api/ request the page makes, in order, with what came back.
  const log = [], reqs = new Map(), bodies = [];
  await b.send("Network.enable");
  b.handlers.set("Network.requestWillBeSent", p => {
    const u = new URL(p.request.url);
    if (!u.pathname.startsWith("/api/")) return;
    const r = { method: p.request.method, path: u.pathname + u.search, body: p.request.postData ?? null };
    reqs.set(p.requestId, r); log.push(r);
  });
  b.handlers.set("Network.responseReceived", p => { const r = reqs.get(p.requestId); if (r) r.status = p.response.status; });
  b.handlers.set("Network.loadingFinished", p => {
    const r = reqs.get(p.requestId); if (!r) return;
    bodies.push(b.send("Network.getResponseBody", { requestId: p.requestId }).then(({ body, base64Encoded }) => { r.response = base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body; }).catch(() => {}));
  });
  const get = pathname => b.ev(`fetch(${JSON.stringify(pathname)}).then(r => r.json())`);

  const signedOut = await (await fetch(`${base}/api/me`)).json();
  await signIn(b, base, "Guest");
  await go(b, "#/", q(".wm-tile"));
  await sleep(4000);
  await go(b, "#/gifts", q("#card-rail .rail-item"));

  const story = {};
  for (const id of STORIES) {
    const old = (await get("/api/sessions")).sessions.find(s => s.story?.id === id);
    if (!old) throw new Error(`no demo chat for ${id}: is data/story-runs.json there?`);
    const from = log.length;
    await b.ev(`location.hash = "#/new?story=${id}&replaces=${old.id}"`);
    await b.waitFor(`document.querySelector('#wrap-end:not([hidden]) [data-wrap="chat"]')`, 180000, `the ending of ${id}'s story`);
    await sleep(2500);
    await Promise.all(bodies);
    const mine = log.slice(from), one = (method, test) => {
      const hit = mine.find(r => r.method === method && test.test(r.path));
      if (!hit?.response || hit.status >= 400) throw new Error(`${id}: no ${method} ${test} in the recording`);
      return { body: hit.body ? JSON.parse(hit.body) : null, response: JSON.parse(hit.response) };
    };
    const create = one("POST", /^\/api\/sessions$/), sid = create.response.id;
    story[id] = {
      sessionId: sid,
      script: one("GET", /^\/api\/stories\/[^/]+\/script$/).response,
      create: create.response,
      presented: one("GET", new RegExp(`^/api/sessions/${sid}$`)).response,
      choose: one("POST", /\/choose$/),
      greeting: one("POST", /\/greeting$/).response,
      confirm: one("POST", /^\/api\/recipients\/\d+\/confirm$/).response,
      sent: one("POST", /\/sent$/).response
    };
    story[id].recipientId = story[id].confirm.recipient.id;
    console.log(`${id}: chat ${sid}, card ${story[id].recipientId}, ${mine.length} requests`);
    await b.click(`document.querySelector('#wrap-end [data-wrap="chat"]')`, { scroll: false });
    await sleep(1200);
    await go(b, "#/gifts", q("#card-rail .rail-item"));
  }

  // The lists as they stand at the end, each preference card, and the calendar for three years in windows.
  const recipients = await get("/api/recipients"), recipient = {};
  for (const r of recipients.recipients) recipient[r.id] = await get(`/api/recipients/${r.id}`);
  const calendar = { holidays: new Map(), dates: new Map(), gifts: new Map() };
  let frame = null;
  const year = Number(DAY.slice(0, 4));
  for (let d = new Date(Date.UTC(year - 1, 11, 1)); d < new Date(Date.UTC(year + 2, 1, 1)); d = new Date(d.getTime() + 56 * 86400000)) {
    const iso = t => t.toISOString().slice(0, 10), c = await get(`/api/calendar?from=${iso(d)}&to=${iso(new Date(d.getTime() + 60 * 86400000))}`);
    frame ??= { today: c.today, seasonalOn: c.seasonalOn, seasonal: c.seasonal, comingUp: c.comingUp, people: c.people, hasOwn: c.hasOwn };
    for (const h of c.holidays) calendar.holidays.set(`${h.id}|${h.date}`, h);
    for (const p of c.dates) calendar.dates.set(`${p.entryId}|${p.date}`, p);
    for (const g of c.gifts) calendar.gifts.set(g.key, g);
  }
  const me = await get("/api/me");
  // The static copy has no mail server behind it.
  const noMail = { available: false, connected: false, email: null, leftToday: 0 };
  const data = {
    recordedOn: DAY,
    signedOut: { ...signedOut, mail: noMail }, login: { user: me.user }, me: { ...me, mail: noMail },
    questionnaire: await get("/api/questionnaire"), fields: await get("/api/fields"), themes: await get("/api/themes"),
    stories: await get("/api/stories"), home: await get("/api/home"), sessions: await get("/api/sessions"), meCard: await get("/api/me/card"),
    recipients, recipient,
    calendar: { ...frame, holidays: [...calendar.holidays.values()], dates: [...calendar.dates.values()], gifts: [...calendar.gifts.values()] },
    story
  };
  if (data.home.shelves.length < 2) throw new Error("the home page came back without its products: are the Walmart settings in .env?");
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `// Made by scripts/record-static.mjs on ${DAY}: what the page and the server said while the three stories played.\n// Product names, prices, ratings and pictures are Walmart.com data as of that day.\nwindow.__WALCART_DEMO__ = ${JSON.stringify(data)};\n`);
  console.log(`${path.relative(ROOT, OUT)}: ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB, recorded for ${DAY}`);
  if (b.errors.length) console.log("page errors:\n  " + b.errors.slice(0, 8).join("\n  "));
} catch (error) {
  console.error("FAILED: " + error.message);
  process.exitCode = 1;
} finally {
  await b?.close().catch(() => {});
  server.kill();
  await sleep(600);
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
