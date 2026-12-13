// Step 12: ready for Cloud Run. The public demo behind one access code, no indexing, a new account on every sign-in, the
// daily caps, Secure cookies behind HTTPS, /healthz, the Walmart key as PEM text, and the staged folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { createWalmart, signedHeaders } from "../server/walmart.mjs";
import { createGoogle, mailSettings } from "../server/mail.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const CODE = "open-sesame-12";

async function serve({ publicMode = true, accessCode = CODE, caps = {}, client = null, mail = mailSettings({}), google = createGoogle() } = {}) {
  const db = openDb(":memory:");
  const settings = { ...config, publicMode, accessCode, cookieSecret: "test-cookie-secret", caps: { ...config.caps, ...caps } };
  const app = createApp({ db, walmart: { configured: false, callsToday: () => 0 }, client, momentum: {}, research, questionnaire, settings, mail, google,
    storyRuns: () => null, snapshot: { product: () => null }, today: () => "2026-12-08" });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (url, { method = "GET", body, cookie = "", headers = {} } = {}) => fetch(base + url, { method, redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const enter = async (headers = {}) => {
    const r = await req("/api/access", { method: "POST", body: { code: CODE }, headers });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  return { db, server, req, enter, close: () => server.close() };
}

test("without the access cookie: every page, file and API is refused; /healthz, robots.txt and the access page are not", async () => {
  const { req, close } = await serve();
  try {
    // Pages (navigations) go to the access page.
    for (const page of ["/", "/index.html?x".replace(".html?x", ""), "/#/gifts".split("#")[0], "/some/page"]) {
      const r = await req(page);
      assert.equal(r.status, 302, page);
      assert.match(r.headers.get("location"), /^\/access/, page);
    }
    // Static files are refused.
    for (const file of ["/app.js", "/styles.css", "/index.html", "/motion.js", "/assets/giftbox/box-open.png", "/assets/cards/greeting-cards.json"]) {
      const r = await req(file);
      assert.equal(r.status, 401, file);
    }
    // Every kind of API answers 401 { code: "ACCESS" }, the Google callback included.
    for (const [method, url] of [["GET", "/api/me"], ["POST", "/api/login"], ["GET", "/api/stories"], ["GET", "/api/themes"], ["GET", "/api/questionnaire"], ["GET", "/api/sessions"],
      ["POST", "/api/sessions"], ["GET", "/api/calendar"], ["GET", "/api/recipients"], ["POST", "/api/mail/disconnect"], ["GET", "/api/mail/google/callback?code=x&state=y"], ["GET", "/api/dev/search?q=x"]]) {
      const r = await req(url, { method, body: method === "POST" ? {} : undefined });
      assert.equal(r.status, 401, `${method} ${url}`);
      assert.equal((await r.json()).code, "ACCESS");
    }
    // Open: health, robots, the access page (plain: no store name, logo or colours).
    assert.deepEqual(await (await req("/healthz")).json(), { ok: true });
    const robots = await req("/robots.txt");
    assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
    const page = await req("/access");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(!/walmart/i.test(html), "no Walmart on the access page");
    assert.ok(!/#0053e2|#ffc220|#0071dc|spark/i.test(html), "none of its colours or its spark");
    assert.match(html, /<h1>Gift Concierge<\/h1>/);
    assert.match(html, /A student prototype\. Enter the access code to continue\./);
    for (const r of [page, robots, await req("/healthz"), await req("/api/me")]) assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  } finally { close(); }
});

test("the right code opens everything; a wrong one says so; five wrong tries lock the address for 10 minutes", async () => {
  const { req, enter, close } = await serve();
  try {
    const wrong = await req("/api/access", { method: "POST", body: { code: "nope" } });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).message, "I'm sorry, that code didn't work. Please check it and try again.");
    const cookie = await enter();
    assert.match(cookie, /^gc_access=/);
    for (const url of ["/", "/app.js", "/styles.css", "/assets/giftbox/box-open.png"]) assert.equal((await req(url, { cookie })).status, 200, url);
    assert.equal((await req("/api/me", { cookie })).status, 200);
    // A forged or tampered cookie does not count.
    assert.equal((await req("/api/me", { cookie: cookie.replace(/.$/, c => (c === "A" ? "B" : "A")) })).status, 401);
    // Five wrong tries from one address (the right-most X-Forwarded-For entry), then even the right code waits.
    const from = { "x-forwarded-for": "198.51.100.7, 203.0.113.9" };
    for (let i = 0; i < 5; i++) assert.equal((await req("/api/access", { method: "POST", body: { code: `bad-${i}` }, headers: from })).status, 401);
    const locked = await req("/api/access", { method: "POST", body: { code: CODE }, headers: from });
    assert.equal(locked.status, 429);
    assert.equal((await locked.json()).code, "LOCKED");
    // Another address is not locked (the left-most entry, which a client can write, is not the one used).
    assert.equal((await req("/api/access", { method: "POST", body: { code: CODE }, headers: { "x-forwarded-for": "203.0.113.9, 198.51.100.8" } })).status, 200);
  } finally { close(); }
});

test("cookies: Secure behind HTTPS, HttpOnly and SameSite=Lax always; the secret from the environment survives a new database", async () => {
  const a = await serve();
  try {
    const plain = (await a.req("/api/access", { method: "POST", body: { code: CODE } })).headers.get("set-cookie");
    assert.match(plain, /HttpOnly; SameSite=Lax; Max-Age=2592000$/);
    const https = (await a.req("/api/access", { method: "POST", body: { code: CODE }, headers: { "x-forwarded-proto": "https" } })).headers.get("set-cookie");
    assert.match(https, /; Secure$/);
    const cookie = https.split(";")[0];
    const login = await a.req("/api/login", { method: "POST", body: { identifier: "Sam" }, cookie, headers: { "x-forwarded-proto": "https" } });
    assert.match(login.headers.get("set-cookie"), /^gc=.*HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
    // A second server with an empty database and the same COOKIE_SECRET still accepts the access cookie.
    const b = await serve();
    try { assert.equal((await b.req("/api/me", { cookie })).status, 200); } finally { b.close(); }
  } finally { a.close(); }
});

test("public mode: the same name twice is two accounts that cannot see each other; the sign-in caps per address", async () => {
  const { req, enter, close } = await serve({ caps: { accountsPerIpPerHour: 3 } });
  try {
    const access = await enter();
    const signIn = async name => {
      const r = await req("/api/login", { method: "POST", body: { identifier: name }, cookie: access });
      const body = await r.json();
      return { status: r.status, body, cookie: `${access}; ${r.headers.get("set-cookie")?.split(";")[0] ?? ""}` };
    };
    const one = await signIn("Maya"), two = await signIn("maya");
    assert.notEqual(one.body.user.id, two.body.user.id);
    const mine = (await (await req("/api/sessions", { method: "POST", body: {}, cookie: one.cookie })).json()).id;
    const sessionsOne = (await (await req("/api/sessions", { cookie: one.cookie })).json()).sessions.map(s => s.id);
    const sessionsTwo = (await (await req("/api/sessions", { cookie: two.cookie })).json()).sessions.map(s => s.id);
    assert.ok(sessionsOne.includes(mine) && !sessionsTwo.includes(mine), "each sees only their own chats");
    const other = await req(`/api/sessions/${mine}`, { cookie: two.cookie });
    assert.equal(other.status, 404, "another account's chat is not found");
    const email = await signIn("maya@example.org");
    assert.equal(email.body.user.email, null, "no address is kept");
    const fourth = await signIn("Maya");
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.code, "TOO_MANY_ACCOUNTS");
    assert.equal((await (await req("/api/me", { cookie: one.cookie })).json()).publicMode, true);
  } finally { close(); }
});

test("daily caps: messages per account, and the Claude allowance (the rules answer and say so)", async () => {
  const requests = [];
  const client = { messages: { create: async params => { requests.push(params); throw new Error("not used"); } } };
  const { db, req, enter, close } = await serve({ caps: { messagesPerAccountPerDay: 2, claudeUsdPerDay: 0.5 }, client });
  try {
    const access = await enter();
    const login = await req("/api/login", { method: "POST", body: { identifier: "Counter" }, cookie: access });
    const cookie = `${access}; ${login.headers.get("set-cookie").split(";")[0]}`;
    const created = await (await req("/api/sessions", { method: "POST", body: {}, cookie })).json();
    // Over today's Claude allowance: intake runs without the model.
    db.prepare("INSERT INTO site_spend (day, usd) VALUES (?, 0.6)").run(new Date().toISOString().slice(0, 10));
    const send = text => req(`/api/sessions/${created.id}/messages`, { method: "POST", body: { text }, cookie });
    assert.equal((await send("It's for my friend's birthday")).status, 200);
    assert.equal(requests.length, 0, "no Claude call once the day's allowance is spent");
    assert.equal((await send("She is 30")).status, 200);
    const third = await send("She likes gardening");
    assert.equal(third.status, 429);
    assert.equal((await third.json()).code, "DAILY_LIMIT");
  } finally { close(); }
});

test("the Walmart daily cap; the private key as PEM text in WALMART_PRIVATE_KEY signs correctly and is never logged", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  // The setting: line breaks written as \n, as a secret often arrives.
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `import { config } from "./server/config.mjs"; process.stdout.write(JSON.stringify({ same: config.walmart.privateKey === process.env.EXPECTED.trim() }));`],
    { cwd: ROOT, env: { ...process.env, WALMART_PRIVATE_KEY: pem.trim().replace(/\n/g, "\\n"), EXPECTED: pem }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(out), { same: true });
  const headers = signedHeaders({ consumerId: "c", keyVersion: "1", privateKey: pem }, 1700000000000);
  assert.ok(crypto.createVerify("RSA-SHA256").update(`c\n1700000000000\n1\n`).verify(publicKey, headers["WM_SEC.AUTH_SIGNATURE"], "base64"));
  const logs = [];
  const db = openDb(":memory:");
  const walmart = createWalmart({ db, consumerId: "c", keyVersion: "1", privateKey: pem, dailyLimit: 2, log: { warn: m => logs.push(m), error: m => logs.push(m) },
    fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }) });
  await walmart.search({ query: "one" });
  await walmart.search({ query: "two" });
  await assert.rejects(walmart.search({ query: "three" }), e => e.code === "WALMART_DAILY_LIMIT");
  await walmart.search({ query: "one" });  // a cached answer still serves
  assert.ok(!logs.join("\n").includes("PRIVATE KEY"));
});

test("the Google callback works for a browser that has the access cookie", async () => {
  const fake = async (url, options) => {
    if (url.endsWith("/token")) return new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send openid email",
      id_token: `x.${Buffer.from(JSON.stringify({ email: "s@gmail.com" })).toString("base64url")}.y` }), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  const mail = mailSettings({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", MAIL_TOKEN_KEY: crypto.randomBytes(32).toString("base64"), PUBLIC_URL: "https://demo.example" });
  const google = createGoogle({ fetch: fake, endpoints: { auth: "https://fake/auth", token: "https://fake/token", revoke: "https://fake/revoke", send: "https://fake/send" } });
  const { req, enter, close } = await serve({ mail, google });
  try {
    const access = await enter();
    const login = await req("/api/login", { method: "POST", body: { identifier: "Mailer" }, cookie: access });
    const cookie = `${access}; ${login.headers.get("set-cookie").split(";")[0]}`;
    const start = await req("/api/mail/google/start?return=%23%2Fme", { cookie });
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const back = await req(`/api/mail/google/callback?code=c&state=${state}`, { cookie: `${cookie}; ${start.headers.get("set-cookie").split(";")[0]}` });
    assert.equal(back.status, 302);
    assert.equal(back.headers.get("location"), "/?mail=connected#/me");
    assert.equal((await (await req("/api/me", { cookie })).json()).mail.connected, true);
  } finally { close(); }
});

test("without PUBLIC_MODE nothing changes: no gate, no noindex, the same name finds the same account", async () => {
  const { req, close } = await serve({ publicMode: false });
  try {
    assert.equal((await req("/api/me")).status, 200);
    assert.equal((await req("/api/me")).headers.get("x-robots-tag"), null);
    assert.equal((await req("/access")).status, 404);
    const a = await (await req("/api/login", { method: "POST", body: { identifier: "Same" } })).json();
    const b = await (await req("/api/login", { method: "POST", body: { identifier: "Same" } })).json();
    assert.equal(a.user.id, b.user.id);
    assert.deepEqual(await (await req("/healthz")).json(), { ok: true });
  } finally { close(); }
});

test("npm run stage: the staged folder has what the container needs and nothing private", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gc-stage-")), "deploy");
  execFileSync(process.execPath, ["scripts/stage-deploy.mjs", out], { cwd: ROOT, encoding: "utf8" });
  const files = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else files.push(path.relative(out, f).split(path.sep).join("/")); } };
  walk(out);
  for (const need of ["server/index.mjs", "web/index.html", "research/holidays.json", "package.json", "package-lock.json", "Dockerfile", ".dockerignore", "questionnaire_config.json"]) assert.ok(files.includes(need), need);
  assert.ok(!files.some(f => /(^|\/)\.env|\.pem$|\.key$|concierge\.sqlite|^data\/upload\/|^data\/team\/|^test\/|^scripts\/|node_modules/.test(f)), files.filter(f => /env|pem|sqlite/.test(f)).join());
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
});
