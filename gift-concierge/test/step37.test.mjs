// Step 37: the online demo opens up. O-1 the access code ends by itself (checked against a fixed clock), O-2 every
// visitor is signed in by the page with one name, O-3 a default recipient for the prototype's mailbox, O-4 defaults for
// what the questionnaire's controls leave empty. All public demo only, each behind its own setting; off, as before.
// Google, Walmart and Claude are faked. The default recipient here is demo-inbox@example.org: the example-address rule
// applies only to a typed address, so the fake mailer receives it.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { accessCodeEnd } from "../server/access.mjs";
import { createGoogle, mailSettings, seal } from "../server/mail.mjs";
import { INTAKE_DEFAULTS, intakeTurn, stepDefaults } from "../server/intake.mjs";
import { buildFirstMessage } from "../server/agent.mjs";
import { modelBrief } from "../server/brief.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const CODE = "open-sesame-37";
const UNTIL = "2026-12-10T08:00:00-08:00", UNTIL_MS = Date.parse(UNTIL);
const INBOX = "demo-inbox@example.org";
const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 50, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

// ---- Google, faked (as in step 27)
const KEY = crypto.randomBytes(32).toString("base64");
const OWN_REFRESH = "1//fake-own-refresh", TEAM_REFRESH = "1//fake-team-refresh", TEAM = "giftconcierge.team@gmail.com";
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]).toString("base64")}`;
const idToken = email => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.y`;
function fakeGoogleFetch() {
  const calls = { token: [], send: [] };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url, options) => {
    if (url.startsWith("https://fake.google/token")) {
      const p = new URLSearchParams(options.body);
      calls.token.push(Object.fromEntries(p));
      if (p.get("grant_type") === "authorization_code") return json(200, { access_token: "ya29.own", refresh_token: OWN_REFRESH, expires_in: 3600, id_token: idToken("shopper@gmail.com"), scope: "https://www.googleapis.com/auth/gmail.send openid email" });
      return json(200, { access_token: `ya29.for-${p.get("refresh_token")}`, expires_in: 3600 });
    }
    if (url.startsWith("https://fake.google/send")) { calls.send.push({ raw: Buffer.from(JSON.parse(options.body).raw, "base64url").toString("utf8") }); return json(200, { id: "m1" }); }
    if (url.startsWith("https://fake.google/revoke")) return json(200, {});
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}

async function serve({ publicMode = true, accessCode = null, until = null, autoLoginName = null, intakeDefaults = false, mailEnv = null, clock = { t: Date.parse("2026-12-09T12:00:00Z") }, client = null } = {}) {
  const db = openDb(":memory:");
  const fake = fakeGoogleFetch();
  const google = createGoogle({ fetch: fake.fetch, endpoints: { auth: "https://fake.google/auth", token: "https://fake.google/token", send: "https://fake.google/send", revoke: "https://fake.google/revoke" } });
  const mail = mailEnv ? mailSettings({ GOOGLE_CLIENT_ID: "client-id.apps", GOOGLE_CLIENT_SECRET: "client-secret", MAIL_TOKEN_KEY: KEY, PUBLIC_URL: "http://localhost:8790", ...mailEnv }) : mailSettings({});
  const logs = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(originals)) console[k] = (...args) => { logs.push(args.map(String).join(" ")); };
  const settings = { ...config, publicMode, accessCode, accessCodeUntil: until, autoLoginName, intakeDefaults, cookieSecret: "test-cookie-secret" };
  const walmart = { configured: true, async search() { return { products: [] }; }, async lookup() { return { products: [] }; }, async reviews() { return {}; }, callsToday: () => 0 };
  const app = createApp({ db, walmart, client, momentum: {}, research, questionnaire, settings, mail, google, now: () => clock.t,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null }, today: () => "2026-12-09" });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (url, { method = "GET", body, cookie = "" } = {}) => fetch(base + url, { method, redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const signIn = async (name, extraCookie = "") => {
    const login = await req("/api/login", { method: "POST", body: { identifier: name }, cookie: extraCookie });
    const cookie = [extraCookie, login.headers.get("set-cookie").split(";")[0]].filter(Boolean).join("; ");
    const call = async (url, body, method = body ? "POST" : "GET") => { const r = await req(url, { method, body, cookie }); return { status: r.status, ...(await r.json()) }; };
    return { call, cookie };
  };
  const close = () => { server.close(); Object.assign(console, originals); };
  return { db, req, signIn, close, logs, fake, clock };
}

test("O-1: the access code ends at ACCESS_CODE_UNTIL, checked on every request against the clock; an unreadable time is no end", async () => {
  assert.equal(accessCodeEnd(UNTIL), UNTIL_MS);
  assert.equal(accessCodeEnd("2026-12-10T16:00:00Z"), UNTIL_MS);
  for (const bad of ["tomorrow morning", "2026-12-10", "2026-12-10T08:00:00", "", null]) assert.equal(accessCodeEnd(bad), null, String(bad));
  const clock = { t: UNTIL_MS - 60_000 };
  const s = await serve({ accessCode: CODE, until: UNTIL, clock });
  try {
    // Before the time: as today.
    assert.equal((await s.req("/api/me")).status, 401);
    assert.match((await s.req("/")).headers.get("location"), /^\/access/);
    assert.equal((await s.req("/access")).status, 200);
    assert.equal((await s.req("/api/access", { method: "POST", body: { code: "wrong" } })).status, 401);
    // The time comes: no cookie needed anywhere; /access goes home; the access call answers ok. Nothing restarted.
    clock.t = UNTIL_MS;
    assert.equal((await s.req("/api/me")).status, 200);
    assert.equal((await s.req("/")).status, 200);
    const access = await s.req("/access");
    assert.equal(access.status, 302); assert.equal(access.headers.get("location"), "/");
    assert.deepEqual(await (await s.req("/api/access", { method: "POST", body: { code: "anything" } })).json(), { ok: true });
    const { call } = await s.signIn("After The Time");
    assert.ok((await call("/api/sessions")).sessions.length >= 3, "accounts and chats work");
  } finally { s.close(); }
  // An unreadable time: the code never ends.
  const never = await serve({ accessCode: CODE, until: "tomorrow morning", clock: { t: UNTIL_MS + 365 * 86400000 } });
  try { assert.equal((await never.req("/api/me")).status, 401); } finally { never.close(); }
  // No end set: as today.
  const plain = await serve({ accessCode: CODE, clock: { t: UNTIL_MS + 86400000 } });
  try { assert.equal((await plain.req("/api/me")).status, 401); } finally { plain.close(); }
});

test("O-2: autoLoginName only when set and in public mode; no GET creates an account", async () => {
  for (const [publicMode, autoLoginName, expected] of [[true, "Sparky", "Sparky"], [true, null, null], [false, "Sparky", null], [false, null, null]]) {
    const s = await serve({ publicMode, autoLoginName });
    try {
      const users = () => s.db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
      const before = users();
      const me = await (await s.req("/api/me")).json();
      assert.equal(me.autoLoginName, expected, `${publicMode} ${autoLoginName}`);
      assert.equal(me.user, null);
      for (const url of ["/", "/api/me", "/api/stories", "/api/questionnaire"]) await s.req(url);
      assert.equal(users(), before, "no account from a GET");
      if (expected) {
        // The page's own sign-in: a new account of its own, each time.
        const a = await s.signIn("Sparky"), b = await s.signIn("Sparky");
        assert.notEqual((await a.call("/api/me")).user.id, (await b.call("/api/me")).user.id);
        assert.equal(users(), before + 2);
      }
    } finally { s.close(); }
  }
});

const DEFAULT_MAIL = { MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: seal(Buffer.from(KEY, "base64"), TEAM_REFRESH), MAIL_DEFAULT_TO: INBOX };
async function storyChat(call) {
  const own = (await call("/api/sessions")).sessions.find(s => s.story?.id === "maya");
  const created = await call("/api/sessions", { story: "maya", replaces: own.id });
  await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true });
  await call(`/api/sessions/${created.id}/greeting`, { text: "Happy birthday, Jordan!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });
  return created.id;
}

test("O-3: an empty address goes to the default recipient with the prototype's mailbox; never logged or stored", async () => {
  const s = await serve({ mailEnv: DEFAULT_MAIL });
  try {
    const { call } = await s.signIn("Default Sender");
    const me = await call("/api/me");
    assert.equal(me.mail.defaultTo, INBOX, "the page is told, to show it");
    const id = await storyChat(call);
    const sent = await call(`/api/sessions/${id}/send-card`, { image: JPEG });
    assert.equal(sent.ok, true); assert.equal(sent.toDefault, true);
    assert.equal(s.fake.calls.send.length, 1);
    assert.ok(s.fake.calls.send[0].raw.includes(`\r\nTo: <${INBOX}>\r\n`), "to the default recipient");
    // An empty string counts as empty too; a typed address is used as today.
    const id2 = await storyChat(call);
    assert.equal((await call(`/api/sessions/${id2}/send-card`, { to: "  ", image: JPEG })).toDefault, true);
    const id3 = await storyChat(call);
    const typed = await call(`/api/sessions/${id3}/send-card`, { to: "friend@real-mail.org", image: JPEG });
    assert.equal(typed.ok, true); assert.equal(typed.toDefault, undefined);
    assert.ok(s.fake.calls.send.at(-1).raw.includes("\r\nTo: <friend@real-mail.org>\r\n"));
    // Not in the database, not in any log line.
    const dump = JSON.stringify(s.db.prepare("SELECT * FROM mail_log").all()) + JSON.stringify(s.db.prepare("SELECT * FROM greeting_messages").all()) + JSON.stringify(s.db.prepare("SELECT * FROM gift_sessions").all());
    assert.ok(!dump.includes(INBOX)); assert.ok(!s.logs.some(l => l.includes(INBOX)));
  } finally { s.close(); }
});

test("O-3: refused without the setting, outside public mode, and for a shopper with their own Gmail; the limits 10 and 100 when set", async () => {
  const off = await serve({ mailEnv: { ...DEFAULT_MAIL, MAIL_DEFAULT_TO: "" } });
  try {
    const { call } = await off.signIn("No Default");
    assert.equal((await call("/api/me")).mail.defaultTo, undefined);
    const r = await call(`/api/sessions/${await storyChat(call)}/send-card`, { image: JPEG });
    assert.equal(r.status, 400); assert.equal(r.code, "INVALID");
  } finally { off.close(); }
  const local = await serve({ publicMode: false, mailEnv: DEFAULT_MAIL });
  try {
    const { call } = await local.signIn("Local Shopper");
    assert.equal((await call("/api/me")).mail.defaultTo, undefined, "public demo only");
    assert.equal((await call(`/api/sessions/${await storyChat(call)}/send-card`, { image: JPEG })).code, "INVALID");
  } finally { local.close(); }
  // Their own Gmail connected: an address is needed, as today.
  const own = await serve({ mailEnv: DEFAULT_MAIL });
  try {
    const { call, cookie } = await own.signIn("Own Gmail");
    const start = await own.req("/api/mail/google/start?return=%23%2Fme", { cookie });
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    await own.req(`/api/mail/google/callback?code=good-code&state=${state}`, { cookie: `${cookie}; ${start.headers.get("set-cookie").split(";")[0]}` });
    const me = await call("/api/me");
    assert.equal(me.mail.connected, true); assert.equal(me.mail.defaultTo, undefined);
    assert.equal((await call(`/api/sessions/${await storyChat(call)}/send-card`, { image: JPEG })).code, "INVALID");
  } finally { own.close(); }
  // The prototype's mailbox limits as settings: 10 per shopper, 100 for the site.
  const limited = await serve({ mailEnv: { ...DEFAULT_MAIL, MAIL_DEFAULT_USER_DAILY: "10", MAIL_DEFAULT_SITE_DAILY: "100" } });
  try {
    const { call } = await limited.signIn("Ten Cards");
    const id = await storyChat(call);
    const userId = (await call("/api/me")).user.id;
    for (let i = 0; i < 10; i++) limited.db.prepare("INSERT INTO mail_log (user_id, session_id, day, sender) VALUES (?, ?, '2026-12-09', 'default')").run(userId, id);
    assert.equal((await call(`/api/sessions/${id}/send-card`, { image: JPEG })).code, "DEFAULT_LIMIT");
    const other = await limited.signIn("Another");
    const otherId = await storyChat(other.call);
    for (let i = 0; i < 90; i++) limited.db.prepare("INSERT INTO mail_log (user_id, session_id, day, sender) VALUES (?, ?, '2026-12-09', 'default')").run(userId, id);
    assert.equal((await other.call(`/api/sessions/${otherId}/send-card`, { image: JPEG })).code, "DEFAULT_SITE_LIMIT");
    assert.equal(limited.fake.calls.send.length, 0);
  } finally { limited.close(); }
});

test("O-4: the defaults table and the step rule (relationship stays required; bundle size only for a curated bundle)", () => {
  assert.deepEqual(INTAKE_DEFAULTS, { occasion: "Just because", interests: ["Arts & crafts"], budget: 50, gift_type: "Either", delivery_zip: "94704", delivery_deadline: "Flexible", bundle_size: 3 });
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["relationship", "occasion", "recipient_name"], { relationship: "Friend" }), { occasion: "Just because" });
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["relationship", "occasion", "recipient_name"], {}), {}, "without the relationship the step is asked again");
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["interests", "age", "gender", "exclusions"], {}), { interests: ["Arts & crafts"] }, "age, gender and things to avoid stay empty");
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["interests", "age"], { custom_interest: "birdwatching" }), {});
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["budget", "gift_type", "bundle_size"], {}), { budget: 50, gift_type: "Either" });
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["budget", "gift_type", "bundle_size"], { gift_type: "Curated bundle" }), { budget: 50, bundle_size: 3 });
  assert.deepEqual(stepDefaults(INTAKE_DEFAULTS, ["delivery_deadline", "delivery_zip"], { delivery_zip: "10001" }), { delivery_deadline: "Flexible" });
});

/** A Claude stand-in that records every request; its answers carry no tool call, so the scripted questions carry on. */
function recordingClient() {
  const requests = [];
  return { requests, messages: { create: async params => { requests.push(JSON.parse(JSON.stringify(params))); return { content: [{ type: "text", text: "Thanks!" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}

test("O-4: controls sent with only the relationship: each step's empty answers take their defaults; _defaults kept, never sent to the model", async () => {
  const client = recordingClient();
  const s = await serve({ intakeDefaults: true, client });
  try {
    const { call } = await s.signIn("Default Answers");
    const { id } = await call("/api/sessions", {});
    // The relationship missing: asked again, no default taken.
    await call(`/api/sessions/${id}/messages`, { answers: {} });
    let brief = JSON.parse(s.db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json);
    assert.equal(brief.occasion, undefined); assert.equal(brief._defaults, undefined);
    // Then each step with its controls left empty.
    await call(`/api/sessions/${id}/messages`, { answers: { relationship: "Friend" } });
    for (let i = 0; i < 4 && (await call(`/api/sessions/${id}`)).session.status === "intake"; i++) await call(`/api/sessions/${id}/messages`, { answers: {} });
    const view = (await call(`/api/sessions/${id}`)).session;
    assert.notEqual(view.status, "intake", "the brief is complete");
    assert.deepEqual(view.answers._defaults, { occasion: "Just because", interests: ["Arts & crafts"], budget: 50, gift_type: "Either", delivery_deadline: "Flexible", delivery_zip: "94704" });
    for (const [k, v] of Object.entries(view.answers._defaults)) assert.deepEqual(view.answers[k], v, k);
    assert.equal(view.answers.relationship, "Friend");
    assert.equal(view.answers.age, undefined, "optional answers stay empty");
    // Nothing sent to the model carries _defaults: the intake turns, the brief and the first message.
    await new Promise(r => setTimeout(r, 200));
    assert.ok(client.requests.length > 0, "the intake model was asked");
    assert.ok(!JSON.stringify(client.requests).includes("_defaults"));
    brief = JSON.parse(s.db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json);
    assert.ok(brief._defaults);
    assert.ok(!JSON.stringify(modelBrief(brief)).includes("_defaults"));
    const session = { id, userId: view.userId, recipientId: view.recipient?.id ?? null, answers: brief, useCard: false, freshMode: false };
    assert.ok(!JSON.stringify(buildFirstMessage(s.db, session, research)).includes("_defaults"));
    assert.ok(!s.db.prepare("SELECT content_json FROM messages WHERE session_id = ?").all(id).some(m => String(m.content_json).includes("_defaults")), "nor in any message kept for the model");
  } finally { s.close(); }
});

test("O-4: typed words are read as today; a changed answer loses its mark; everything off: no defaults", async () => {
  // A typed sentence without the controls: no defaults.
  const s = await serve({ intakeDefaults: true });
  try {
    const { call } = await s.signIn("Typed Words");
    const { id } = await call("/api/sessions", {});
    await call(`/api/sessions/${id}/messages`, { text: "It's for my friend" });
    const brief = JSON.parse(s.db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json);
    assert.equal(brief.occasion, undefined); assert.equal(brief._defaults, undefined);
  } finally { s.close(); }
  // The mark goes when the answer changes.
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const answers = { relationship: "Friend", occasion: "Just because", interests: ["Arts & crafts"], budget: 50, _defaults: { occasion: "Just because", budget: 50 }, _intake: { asked: ["who", "about"], fieldsAsked: [] } };
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'intake')").run(userId, JSON.stringify(answers)).lastInsertRowid);
  db.prepare("INSERT INTO messages (session_id, role, content_json, phase, ui_json) VALUES (?, 'assistant', '\"\"', 'ui', ?)").run(id, JSON.stringify({ kind: "ask", fields: [{ id: "budget" }, { id: "gift_type" }, { id: "bundle_size" }] }));
  const out = await intakeTurn({ db, session: { id, userId, answers }, questionnaire, formAnswers: { budget: 80, gift_type: "Individual gift" }, defaults: INTAKE_DEFAULTS, log: { warn() {} } });
  assert.deepEqual(out.answers._defaults, { occasion: "Just because" }, "the budget the shopper set is no longer a default");
  // Off (the setting unset, or outside public mode): an empty step is asked again as today.
  for (const opts of [{ intakeDefaults: false }, { intakeDefaults: true, publicMode: false }]) {
    const t = await serve(opts);
    try {
      const { call } = await t.signIn("Defaults Off");
      const { id: sid } = await call("/api/sessions", {});
      await call(`/api/sessions/${sid}/messages`, { answers: { relationship: "Friend" } });
      const b = JSON.parse(t.db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(sid).brief_json);
      assert.equal(b.occasion, undefined); assert.equal(b._defaults, undefined);
      assert.equal((await call("/api/me")).intakeDefaults, false);
    } finally { t.close(); }
  }
});
