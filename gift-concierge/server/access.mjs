// Step 12: the public demo sits behind one access code. Without the signed access cookie every page, API and static file
// is refused, except /healthz, /robots.txt and the plain access page (which carries no store name, logo or colours).
// Five wrong tries from one address within 10 minutes lock it for 10 minutes. The code is compared in constant time.
import crypto from "node:crypto";

const DAY = 86_400_000;
const sha = text => crypto.createHash("sha256").update(String(text)).digest();
/** The client's address: the right-most X-Forwarded-For entry (the one Cloud Run's front end adds), else the socket's. */
export function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map(s => s.trim()).filter(Boolean);
  return forwarded.at(-1) || req.socket?.remoteAddress || "unknown";
}
/** Behind HTTPS (Cloud Run terminates TLS and says so in X-Forwarded-Proto). */
export const isHttps = req => Boolean(req.secure) || String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https";
export const cookieFlags = (req, maxAgeSeconds, path = "/") => `Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${isHttps(req) ? "; Secure" : ""}`;

export const ACCESS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><link rel="icon" href="data:,"><title>Gift Concierge</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f4f4; color: #222; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: min(360px, calc(100vw - 40px)); background: #fff; border: 1px solid #ddd; border-radius: 12px; padding: 28px 24px; }
  h1 { font-size: 1.4rem; margin: 0 0 6px; }
  p { margin: 0 0 18px; color: #555; }
  label { display: block; font-size: 0.9rem; margin-bottom: 6px; }
  input { box-sizing: border-box; width: 100%; padding: 10px 12px; font: inherit; border: 1px solid #aaa; border-radius: 8px; }
  button { margin-top: 12px; width: 100%; padding: 10px 12px; font: inherit; font-weight: 600; color: #fff; background: #333; border: 0; border-radius: 8px; cursor: pointer; }
  button:disabled { opacity: 0.6; }
  #message { min-height: 1.5em; margin: 12px 0 0; color: #a00; font-size: 0.9rem; }
</style></head>
<body><main>
  <h1>Gift Concierge</h1>
  <p>A student prototype. Enter the access code to continue.</p>
  <form id="access"><label for="code">Access code</label><input id="code" name="code" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Continue</button><p id="message" role="alert"></p></form>
</main>
<script>
  const form = document.getElementById("access"), message = document.getElementById("message");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true; message.textContent = "";
    try {
      const response = await fetch("/api/access", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: document.getElementById("code").value }) });
      const body = await response.json().catch(() => ({}));
      if (response.ok) { const next = new URLSearchParams(location.search).get("next"); location.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/"); return; }
      message.textContent = body.message || "I'm sorry, that code didn't work. Please check it and try again.";
    } catch { message.textContent = "I'm sorry, something went wrong on our side. Please try again."; }
    button.disabled = false;
  });
</script>
</body></html>`;

/**
 * The gate: routes for the access page and the check every other request goes through. secret signs the cookie; the
 * cookie also carries a fingerprint of the code, so a new ACCESS_CODE turns old cookies away.
 */
/**
 * Step 37 (O-1): when the access code ends, as a time in ms, or null for "no end" (unset, or not a readable time). The
 * value is an ISO time with its offset, for example 2026-12-10T08:00:00-08:00.
 */
export function accessCodeEnd(value) {
  const text = String(value ?? "").trim();
  if (!text || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

export function createAccessGate({ code, secret, now = Date.now }) {
  const codeHash = sha(code);
  const fingerprint = codeHash.toString("hex").slice(0, 16);
  const mac = value => crypto.createHmac("sha256", secret).update(`access:${value}:${fingerprint}`).digest("base64url");
  const fails = new Map();  // ip -> { times: [], lockedUntil }
  const issue = () => { const exp = now() + 30 * DAY; return `${exp}.${mac(exp)}`; };
  function has(req) {
    const raw = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith("gc_access="))?.slice(10) ?? "";
    const [exp, sig] = raw.split(".");
    if (!exp || !sig || Number(exp) < now()) return false;
    const want = Buffer.from(mac(exp)), got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  function attempt(req, given) {
    const ip = clientIp(req), t = now();
    const entry = fails.get(ip) ?? { times: [], lockedUntil: 0 };
    if (entry.lockedUntil > t) return { status: 429, body: { code: "LOCKED", message: "I'm sorry, that's too many tries for now. Please wait 10 minutes and try again." } };
    const right = crypto.timingSafeEqual(sha(String(given ?? "")), codeHash);
    if (right) { fails.delete(ip); return { status: 200, body: { ok: true }, cookie: issue() }; }
    entry.times = [...entry.times.filter(x => t - x < 10 * 60_000), t];
    if (entry.times.length >= 5) { entry.lockedUntil = t + 10 * 60_000; entry.times = []; }
    fails.set(ip, entry);
    return { status: 401, body: { code: "WRONG", message: "I'm sorry, that code didn't work. Please check it and try again." } };
  }
  return { has, attempt };
}
