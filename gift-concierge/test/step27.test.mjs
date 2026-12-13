// Step 27: cards go out from the prototype's own mailbox unless the shopper connects theirs. Google is faked (token and
// send endpoints answer from this test); nothing is sent anywhere and no real credential is used.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { createGoogle, mailSettings, seal } from "../server/mail.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

const KEY = crypto.randomBytes(32).toString("base64");
const OWN_REFRESH = "1//fake-own-refresh", TEAM_REFRESH = "1//fake-team-refresh";
const TEAM = "giftconcierge.team@gmail.com";
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]).toString("base64")}`;
const idToken = email => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.y`;

function fakeGoogleFetch({ connectEmail = "shopper@gmail.com" } = {}) {
  const calls = { token: [], send: [], revoke: [] };
  const behaviour = { refresh: "ok", send: "ok" };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url, options) => {
    if (url.startsWith("https://fake.google/token")) {
      const p = new URLSearchParams(options.body);
      calls.token.push(Object.fromEntries(p));
      if (p.get("grant_type") === "authorization_code") return json(200, { access_token: "ya29.own", refresh_token: OWN_REFRESH, expires_in: 3600, id_token: idToken(connectEmail), scope: "https://www.googleapis.com/auth/gmail.send openid email" });
      if (behaviour.refresh === "revoked") return json(400, { error: "invalid_grant" });
      return json(200, { access_token: `ya29.for-${p.get("refresh_token")}`, expires_in: 3600 });
    }
    if (url.startsWith("https://fake.google/send")) {
      calls.send.push({ auth: options.headers.authorization, raw: Buffer.from(JSON.parse(options.body).raw, "base64url").toString("utf8") });
      return behaviour.send === "ok" ? json(200, { id: "m1" }) : json(500, { error: "backend" });
    }
    if (url.startsWith("https://fake.google/revoke")) { calls.revoke.push(new URLSearchParams(options.body).get("token")); return json(200, {}); }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls, behaviour };
}

async function serve(env = {}, { connectEmail } = {}) {
  const db = openDb(":memory:");
  const fake = fakeGoogleFetch({ connectEmail });
  const google = createGoogle({ fetch: fake.fetch, endpoints: { auth: "https://fake.google/auth", token: "https://fake.google/token", send: "https://fake.google/send", revoke: "https://fake.google/revoke" } });
  const mail = mailSettings({ GOOGLE_CLIENT_ID: "client-id.apps", GOOGLE_CLIENT_SECRET: "client-secret", MAIL_TOKEN_KEY: KEY, PUBLIC_URL: "http://localhost:8790", ...env });
  const logs = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(originals)) console[k] = (...args) => { logs.push(args.map(String).join(" ")); };
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: config, mail, google,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null }, today: () => "2026-12-08" });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const call = async (url, body, method = body ? "POST" : "GET") => { const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, ...(await r.json()) }; };
    const raw = (url, extraCookie = "") => fetch(base + url, { redirect: "manual", headers: { cookie: [cookie, extraCookie].filter(Boolean).join("; ") } });
    return { call, raw };
  };
  const close = () => { server.close(); Object.assign(console, originals); };
  return { db, fake, signIn, close, logs };
}
async function connect(user) {
  const start = await user.raw("/api/mail/google/start?return=%23%2Fme");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  await user.raw(`/api/mail/google/callback?code=good-code&state=${state}`, start.headers.get("set-cookie").split(";")[0]);
}
async function storyChat(user, story = "maya") {
  const own = (await user.call("/api/sessions")).sessions.find(s => s.story?.id === story);
  const created = await user.call("/api/sessions", { story, replaces: own.id });
  const single = research.stories.find(s => s.id === story).demo.choose === "single";
  await user.call(`/api/sessions/${created.id}/choose`, single ? { itemId: String({ maya: 1, michael: 2, david: 3 }[story] * 10 + 1), scripted: true } : { bundleIndex: 0, scripted: true });
  await user.call(`/api/sessions/${created.id}/greeting`, { text: "Happy birthday, Jordan!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });
  return created.id;
}
const fromLine = raw => raw.split("\r\n\r\n")[0].split("\r\n").find(l => l.startsWith("From:"));
const sealed = () => seal(Buffer.from(KEY, "base64"), TEAM_REFRESH);

test("with no connection of their own, the card goes from the prototype's mailbox, and the log keeps the kind and no address", async () => {
  const { db, fake, signIn, close, logs } = await serve({ MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: sealed() });
  try {
    const user = await signIn("Maya Default");
    const me = await user.call("/api/me");
    assert.deepEqual(me.mail, { available: true, connected: false, email: null, defaultEmail: TEAM, leftToday: 50 });
    const id = await storyChat(user);
    const sent = await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG });
    assert.equal(sent.ok, true, "no Connect stop: Send just sends");
    assert.equal(fromLine(fake.calls.send[0].raw), `From: "Maya via Gift Concierge" <${TEAM}>`);
    assert.doesNotMatch(fake.calls.send[0].raw.split("\r\n\r\n")[0], /walmart/i);
    assert.equal(fake.calls.token.at(-1).refresh_token, TEAM_REFRESH, "the default's own sealed token");
    const log = db.prepare("SELECT * FROM mail_log").all();
    assert.deepEqual(log.map(r => r.sender), ["default"]);
    assert.ok(!JSON.stringify(log).includes("real-mail"));
    assert.ok(!logs.join("\n").includes("real-mail") && !logs.join("\n").includes(TEAM_REFRESH));
    assert.equal(sent.mail.leftToday, 49);
    const modelRows = JSON.stringify(db.prepare("SELECT content_json FROM messages WHERE session_id = ?").all(id));
    assert.ok(!modelRows.includes(TEAM) && !modelRows.includes("real-mail"), "the model never sees an address");
  } finally { close(); }
});

test("the shopper's own connection is used first", async () => {
  const { db, fake, signIn, close } = await serve({ MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: sealed() });
  try {
    const user = await signIn("Own Sender");
    await connect(user);
    const me = await user.call("/api/me");
    assert.equal(me.mail.connected, true);
    assert.equal(me.mail.defaultEmail, undefined, "with their own mailbox the line is as before");
    const id = await storyChat(user);
    assert.equal((await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG })).ok, true);
    assert.equal(fromLine(fake.calls.send[0].raw), `From: "Maya via Gift Concierge" <shopper@gmail.com>`);
    assert.deepEqual(db.prepare("SELECT sender FROM mail_log").all().map(r => r.sender), ["own"]);
  } finally { close(); }
});

test("the default sender's own limits: per shopper and for the site; a shopper's own mailbox keeps its limits", async () => {
  const { signIn, close } = await serve({ MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: sealed(), MAIL_DEFAULT_USER_DAILY: "2", MAIL_DEFAULT_SITE_DAILY: "3" });
  try {
    const a = await signIn("Limit A"), b = await signIn("Limit B");
    const chatsA = [await storyChat(a, "maya"), await storyChat(a, "michael"), await storyChat(a, "david")];
    assert.equal((await a.call(`/api/sessions/${chatsA[0]}/send-card`, { to: "one@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await a.call(`/api/sessions/${chatsA[1]}/send-card`, { to: "two@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await a.call(`/api/sessions/${chatsA[2]}/send-card`, { to: "three@real-mail.org", image: JPEG })).code, "DEFAULT_LIMIT");
    const chatsB = [await storyChat(b, "maya"), await storyChat(b, "michael")];
    assert.equal((await b.call(`/api/sessions/${chatsB[0]}/send-card`, { to: "four@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await b.call(`/api/sessions/${chatsB[1]}/send-card`, { to: "five@real-mail.org", image: JPEG })).code, "DEFAULT_SITE_LIMIT");
    assert.equal((await b.call("/api/me")).mail.leftToday, 0);
    // Their own Gmail is not held back by the default's limits.
    await connect(a);
    assert.equal((await a.call(`/api/sessions/${chatsA[2]}/send-card`, { to: "three@real-mail.org", image: JPEG })).ok, true);
  } finally { close(); }
});

test("a failing default sender gives the apologetic status, keeps the card saved, and logs no address", async () => {
  const { db, fake, signIn, close, logs } = await serve({ MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: sealed() });
  try {
    const user = await signIn("Unlucky Sender");
    const id = await storyChat(user);
    fake.behaviour.refresh = "revoked";
    const r = await user.call(`/api/sessions/${id}/send-card`, { to: "pal@real-mail.org", image: JPEG });
    assert.equal(r.ok, false);
    assert.equal(r.code, "DEFAULT_FAILED");
    assert.equal(fake.calls.send.length, 0);
    const card = db.prepare("SELECT saved, sent_at FROM greeting_messages WHERE session_id = ? ORDER BY id DESC LIMIT 1").get(id);
    assert.deepEqual([card.saved, card.sent_at], [1, null], "the card stays saved, not marked sent");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_log").get().n, 0);
    assert.ok(logs.some(l => l.includes("default sender failed")));
    assert.ok(!logs.join("\n").includes("real-mail") && !logs.join("\n").includes(TEAM), "no address in the log");
    // A sealed token that cannot be read (another key) fails the same way.
    fake.behaviour.refresh = "ok";
    const { signIn: signIn2, close: close2 } = await serve({ MAIL_DEFAULT_EMAIL: TEAM, MAIL_DEFAULT_TOKEN: seal(crypto.randomBytes(32), TEAM_REFRESH) });
    try {
      const other = await signIn2("Other Key");
      const chat = await storyChat(other);
      assert.equal((await other.call(`/api/sessions/${chat}/send-card`, { to: "pal@real-mail.org", image: JPEG })).code, "DEFAULT_FAILED");
    } finally { close2(); }
  } finally { close(); }
});

test("with no default configured, everything is as in step 23", async () => {
  const { signIn, close } = await serve();
  try {
    const user = await signIn("Plain Sender");
    assert.deepEqual((await user.call("/api/me")).mail, { available: true, connected: false, email: null, leftToday: 10 });
    const id = await storyChat(user);
    assert.equal((await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG })).code, "NOT_CONNECTED");
  } finally { close(); }
});

test("locally, MAIL_DEFAULT_EMAIL alone uses the connected account with that address", async () => {
  const { db, fake, signIn, close } = await serve({ MAIL_DEFAULT_EMAIL: TEAM.toUpperCase() }, { connectEmail: TEAM });
  try {
    const shopper = await signIn("Shopper Without Gmail");
    assert.equal((await shopper.call("/api/me")).mail.defaultEmail, undefined, "no such account yet: no default");
    const id = await storyChat(shopper);
    assert.equal((await shopper.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG })).code, "NOT_CONNECTED");
    const team = await signIn("Team Member");
    await connect(team);  // connects TEAM in the local app
    assert.equal((await shopper.call("/api/me")).mail.defaultEmail, TEAM);
    await new Promise(r => setTimeout(r, 0));
    const sent = await shopper.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG });
    assert.equal(sent.ok, true);
    assert.equal(fromLine(fake.calls.send.at(-1).raw), `From: "Maya via Gift Concierge" <${TEAM}>`);
    assert.equal(fake.calls.token.at(-1).refresh_token, OWN_REFRESH, "the connected account's sealed token");
    assert.deepEqual(db.prepare("SELECT sender FROM mail_log").all().map(r => r.sender), ["default"]);
  } finally { close(); }
});
