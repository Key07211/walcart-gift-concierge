// Step 23: Connect Gmail and email the card from it. Google is faked here (its token, send and revoke endpoints answer
// from this test through an injected fetch); nothing is sent anywhere and no real credential is used.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { buildMessage, cardJpeg, createGoogle, displayName, FOOTER, mailSettings, seal, unseal } from "../server/mail.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

const KEY = crypto.randomBytes(32).toString("base64");
const REFRESH = "1//fake-refresh-token-PLAINTEXT-abc123", ACCESS = "ya29.fake-access-token";
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]).toString("base64")}`;
const idToken = email => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.y`;

/** A stand-in for Google's token, send and revoke endpoints. */
function fakeGoogleFetch() {
  const calls = { token: [], send: [], revoke: [] };
  const behaviour = { refresh: "ok", send: "ok", grantScope: "https://www.googleapis.com/auth/gmail.send openid https://www.googleapis.com/auth/userinfo.email" };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url, options) => {
    if (url.startsWith("https://fake.google/token")) {
      const p = new URLSearchParams(options.body);
      calls.token.push(Object.fromEntries(p));
      if (p.get("grant_type") === "authorization_code") return p.get("code") === "good-code"
        ? json(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, id_token: idToken("shopper@gmail.com"), scope: behaviour.grantScope })
        : json(400, { error: "invalid_grant" });
      if (behaviour.refresh === "revoked") return json(400, { error: "invalid_grant" });
      return json(200, { access_token: `${ACCESS}-2`, expires_in: 3600 });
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

async function serve({ configured = true, perAccount = 10, total = 200, day = "2026-12-08" } = {}) {
  const db = openDb(":memory:");
  const fake = fakeGoogleFetch();
  const google = createGoogle({ fetch: fake.fetch, endpoints: { auth: "https://fake.google/auth", token: "https://fake.google/token", send: "https://fake.google/send", revoke: "https://fake.google/revoke" } });
  const mail = mailSettings(configured ? { GOOGLE_CLIENT_ID: "client-id.apps", GOOGLE_CLIENT_SECRET: "client-SECRET-xyz", MAIL_TOKEN_KEY: KEY, PUBLIC_URL: "http://localhost:8790",
    MAIL_DAILY_PER_ACCOUNT: String(perAccount), MAIL_DAILY_TOTAL: String(total) } : {});
  let today = day;
  const logs = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(originals)) console[k] = (...args) => { logs.push(args.map(String).join(" ")); };
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: config, mail, google,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null }, today: () => today });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const call = async (url, body, method = body ? "POST" : "GET") => { const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, ...(await r.json()) }; };
    const raw = (url, extraCookie = "") => fetch(base + url, { redirect: "manual", headers: { cookie: [cookie, extraCookie].filter(Boolean).join("; ") } });
    return { call, raw, cookie };
  };
  const close = () => { server.close(); Object.assign(console, originals); };
  return { db, fake, signIn, close, logs, setToday: d => { today = d; } };
}
/** Connect Gmail through the fake consent: start, then come back with the given code and state. */
async function connect(user, { code = "good-code", stateOverride = null, error = null } = {}) {
  const start = await user.raw("/api/mail/google/start?return=%23%2Fme");
  const location = new URL(start.headers.get("location"));
  const oauthCookie = start.headers.get("set-cookie").split(";")[0];
  const state = stateOverride ?? location.searchParams.get("state");
  const query = error ? `error=${error}&state=${state}` : `code=${code}&state=${state}`;
  const back = await user.raw(`/api/mail/google/callback?${query}`, oauthCookie);
  return { start, location, back };
}
async function storyChat(user, story = "maya") {
  const own = (await user.call("/api/sessions")).sessions.find(s => s.story?.id === story);
  const created = await user.call("/api/sessions", { story, replaces: own.id });
  const single = research.stories.find(s => s.id === story).demo.choose === "single";
  await user.call(`/api/sessions/${created.id}/choose`, single ? { itemId: String({ maya: 1, michael: 2, david: 3 }[story] * 10 + 1), scripted: true } : { bundleIndex: 0, scripted: true });
  await user.call(`/api/sessions/${created.id}/greeting`, { text: "Happy birthday, <b>Jordan</b> & friends!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });
  return created.id;
}

test("connecting: only gmail.send and openid email, a checked state, a cancel changes nothing, the token kept encrypted", async () => {
  const { db, fake, signIn, close } = await serve();
  try {
    const user = await signIn("Mail Owner");
    let me = await user.call("/api/me");
    assert.deepEqual(me.mail, { available: true, connected: false, email: null, leftToday: 10 });
    // A wrong state is refused and nothing is exchanged or stored.
    const wrong = await connect(user, { stateOverride: "not-the-state" });
    assert.equal(wrong.back.status, 400);
    assert.equal(fake.calls.token.length, 0);
    // The consent page asked for exactly these scopes, offline, with consent and a state.
    const p = wrong.location.searchParams;
    assert.equal(p.get("scope"), "https://www.googleapis.com/auth/gmail.send openid email");
    assert.deepEqual([p.get("access_type"), p.get("prompt"), p.get("response_type"), p.get("redirect_uri")], ["offline", "consent", "code", "http://localhost:8790/api/mail/google/callback"]);
    assert.ok(p.get("state")?.length >= 20);
    assert.ok(!wrong.start.headers.get("location").includes("SECRET"), "the client secret never leaves the server");
    // Cancelled on Google's page: back to where it started, not connected.
    const cancelled = await connect(user, { error: "access_denied" });
    assert.equal(cancelled.back.status, 302);
    assert.equal(cancelled.back.headers.get("location"), "/?mail=failed#/me");
    assert.equal((await user.call("/api/me")).mail.connected, false);
    // Unticked the send permission on the consent page: not connected, and what was granted is revoked.
    fake.behaviour.grantScope = "openid email";
    assert.equal((await connect(user)).back.headers.get("location"), "/?mail=failed#/me");
    assert.equal(fake.calls.revoke.length, 1);
    fake.behaviour.grantScope = "https://www.googleapis.com/auth/gmail.send openid email";
    // Connected.
    const ok = await connect(user);
    assert.equal(ok.back.headers.get("location"), "/?mail=connected#/me");
    me = await user.call("/api/me");
    assert.deepEqual([me.mail.connected, me.mail.email], [true, "shopper@gmail.com"]);
    assert.ok(!JSON.stringify(me).includes(REFRESH) && !JSON.stringify(me).includes(ACCESS), "no token in any answer");
    // In the database only ciphertext: the plaintext token appears nowhere.
    const dump = db.prepare("SELECT * FROM mail_accounts").all();
    assert.equal(dump.length, 1);
    assert.ok(!JSON.stringify(dump).includes(REFRESH) && !JSON.stringify(dump).includes("fake-refresh"));
    assert.equal(unseal(Buffer.from(KEY, "base64"), dump[0].refresh_token_enc), REFRESH);
    assert.throws(() => unseal(crypto.randomBytes(32), dump[0].refresh_token_enc), "another key cannot read it");
  } finally { close(); }
});

test("Disconnect and Delete all my data revoke at Google and delete the record", async () => {
  const { db, fake, signIn, close } = await serve();
  try {
    const a = await signIn("Disconnector");
    await connect(a);
    const after = await a.call("/api/mail/disconnect", {});
    assert.equal(after.mail.connected, false);
    assert.deepEqual(fake.calls.revoke, [REFRESH]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_accounts").get().n, 0);
    const b = await signIn("Deleter");
    await connect(b);
    await b.call("/api/me", undefined, "DELETE");
    assert.deepEqual(fake.calls.revoke, [REFRESH, REFRESH]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_accounts").get().n, 0);
  } finally { close(); }
});

test("sending: one recipient, the saved card's words, no Walmart in name or subject, the footer twice, the card inline", async () => {
  const { db, fake, signIn, close, logs } = await serve();
  try {
    const user = await signIn("Maya Sender");
    const id = await storyChat(user);
    assert.equal((await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG })).code, "NOT_CONNECTED");
    await connect(user);
    const sent = await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG, text: "INJECTED words from the request", subject: "Walmart deal", cc: "x@y.org" });
    assert.equal(sent.ok, true);
    assert.ok(sent.sentAt);
    assert.equal(fake.calls.send.length, 1);
    const raw = fake.calls.send[0].raw;
    const headers = raw.split("\r\n\r\n")[0], lines = headers.split("\r\n");
    assert.ok(lines.includes('From: "Maya via Gift Concierge" <shopper@gmail.com>'), headers);
    assert.ok(lines.includes("To: <friend@real-mail.org>"));
    assert.equal(lines.filter(l => /^(cc|bcc):/i.test(l)).length, 0);
    assert.equal((headers.match(/@/g) ?? []).length, 2, "one sender, one recipient");
    assert.ok(lines.includes("Subject: Happy birthday!"));
    assert.doesNotMatch(lines.filter(l => /^(From|Subject):/.test(l)).join(), /walmart/i);
    // Decode the parts.
    const parts = [...raw.matchAll(/Content-Type: (text\/plain|text\/html)[^\r]*\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n\r\n/g)].map(m => [m[1], Buffer.from(m[2].replace(/\r\n/g, ""), "base64").toString("utf8")]);
    const text = parts.find(p => p[0] === "text/plain")[1], html = parts.find(p => p[0] === "text/html")[1];
    assert.ok(text.includes("Happy birthday, <b>Jordan</b> & friends!") && text.includes("Love, Maya") && text.includes(FOOTER));
    assert.ok(html.includes("Happy birthday, &lt;b&gt;Jordan&lt;/b&gt; &amp; friends!"), "the words escaped in HTML");
    assert.ok(html.includes(FOOTER.replace("'", "&#39;")));
    assert.ok(!raw.includes("INJECTED") && !text.includes("INJECTED"), "the request's own words are ignored");
    assert.match(html, /src="cid:card@giftconcierge"/);
    assert.doesNotMatch(html, /src="https?:/, "no remote images");
    assert.match(raw, /Content-Type: image\/jpeg; name="card.jpg"\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <card@giftconcierge>\r\nContent-Disposition: inline/);
    assert.equal(fake.calls.send[0].auth, `Bearer ${ACCESS}`);
    // Recorded: the time, a count row without the address, the closing line once.
    const log = db.prepare("SELECT * FROM mail_log").all();
    assert.equal(log.length, 1);
    assert.ok(!JSON.stringify(log).includes("real-mail") && !JSON.stringify(db.prepare("SELECT * FROM greeting_messages").all()).includes("real-mail"));
    assert.equal(sent.session.thread.filter(m => m.ui?.kind === "closing").length, 1);
    assert.ok(!logs.join("\n").includes("real-mail") && !logs.join("\n").includes(REFRESH) && !logs.join("\n").includes("good-code"), "no address, token or code in the logs");
    // A repeat within 10 seconds answers the same and sends nothing.
    const again = await user.call(`/api/sessions/${id}/send-card`, { to: "friend@real-mail.org", image: JPEG });
    assert.equal(again.ok, true);
    assert.equal(fake.calls.send.length, 1);
    // Nothing about mail reaches the model's copy of the conversation.
    const modelRows = JSON.stringify(db.prepare("SELECT content_json FROM messages WHERE session_id = ?").all(id));
    assert.ok(!modelRows.includes("real-mail") && !modelRows.includes("shopper@gmail.com") && !modelRows.includes(ACCESS));
  } finally { close(); }
});

test("refused before anything is sent: example addresses, bad addresses, not a JPEG, too large; failures record nothing", async () => {
  const { db, fake, signIn, close } = await serve();
  try {
    const user = await signIn("Careful Sender");
    const id = await storyChat(user);
    await connect(user);
    const send = body => user.call(`/api/sessions/${id}/send-card`, body);
    const example = await send({ to: "jordan.ellis@example.com", image: JPEG });
    assert.deepEqual([example.ok, example.example], [true, true]);
    assert.equal(fake.calls.send.length, 0, "an example address is never sent");
    await new Promise(r => setTimeout(r, 0));
    for (const to of ["not-an-address", "a@b.org, c@d.org", "x@y.org\r\nBcc: z@q.org", ""]) {
      const other = await openDbFreeSend(user, id, { to, image: JPEG });
      assert.equal(other.code, "INVALID", to);
    }
    const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64")}`;
    assert.equal((await openDbFreeSend(user, id, { to: "pal@real-mail.org", image: png })).code, "INVALID");
    const fakeJpeg = `data:image/jpeg;base64,${Buffer.from("not really a jpeg").toString("base64")}`;
    assert.equal((await openDbFreeSend(user, id, { to: "pal@real-mail.org", image: fakeJpeg })).code, "INVALID");
    const huge = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2 * 1024 * 1024)]).toString("base64")}`;
    assert.equal((await openDbFreeSend(user, id, { to: "pal@real-mail.org", image: huge })).code, "INVALID");
    // Google fails: FAILED, no time, no closing line, no count.
    fake.behaviour.send = "error";
    const failed = await openDbFreeSend(user, id, { to: "pal@real-mail.org", image: JPEG });
    assert.equal(failed.code, "FAILED");
    assert.equal(db.prepare("SELECT sent_at FROM greeting_messages WHERE session_id = ? AND saved = 1").get(id).sent_at, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND ui_json LIKE '%closing%'").get(id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_log").get().n, 0);
  } finally { close(); }
});
// Each call in a new chat-less window: the 10-second repeat guard is per chat, so wait it out by using a fresh time.
async function openDbFreeSend(user, id, body) {
  const r = await user.call(`/api/sessions/${id}/send-card`, body);
  await new Promise(resolve => setTimeout(resolve, 0));
  return r;
}

test("limits per account and for the whole site, back the next day; an expired connection asks to reconnect; not configured is MAIL_OFF", async () => {
  const { db, fake, signIn, close, setToday } = await serve({ perAccount: 2, total: 3 });
  try {
    const a = await signIn("Limit A"), b = await signIn("Limit B");
    const chatsA = [await storyChat(a, "maya"), await storyChat(a, "michael"), await storyChat(a, "david")];
    await connect(a);
    assert.equal((await a.call(`/api/sessions/${chatsA[0]}/send-card`, { to: "one@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await a.call(`/api/sessions/${chatsA[1]}/send-card`, { to: "two@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await a.call(`/api/sessions/${chatsA[2]}/send-card`, { to: "three@real-mail.org", image: JPEG })).code, "LIMIT");
    assert.equal((await a.call("/api/me")).mail.leftToday, 0);
    const chatB = [await storyChat(b, "maya"), await storyChat(b, "michael")];
    await connect(b);
    assert.equal((await b.call(`/api/sessions/${chatB[0]}/send-card`, { to: "four@real-mail.org", image: JPEG })).ok, true);
    assert.equal((await b.call(`/api/sessions/${chatB[1]}/send-card`, { to: "five@real-mail.org", image: JPEG })).code, "LIMIT", "the site's total");
    setToday("2026-12-09");
    assert.equal((await a.call(`/api/sessions/${chatsA[2]}/send-card`, { to: "three@real-mail.org", image: JPEG })).ok, true, "a new day");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_log").get().n, 4);
    assert.equal(fake.calls.send.length, 4);
  } finally { close(); }
  const off = await serve({ configured: false });
  try {
    const user = await off.signIn("No Mail");
    assert.deepEqual((await user.call("/api/me")).mail, { available: false, connected: false, email: null, leftToday: 0 });
    const id = await storyChat(user);
    assert.equal((await user.call(`/api/sessions/${id}/send-card`, { to: "pal@real-mail.org", image: JPEG })).code, "MAIL_OFF");
    assert.equal((await user.raw("/api/mail/google/start")).status, 404);
  } finally { off.close(); }
});

test("an expired connection: the send answers RECONNECT and the page is told to connect again", async () => {
  const { db, fake, signIn, close } = await serve();
  try {
    const user = await signIn("Expired");
    const id = await storyChat(user);
    // Connected with a stored token only (as after a server restart: no access token in memory).
    const userId = db.prepare("SELECT id FROM users WHERE name = 'Expired'").get().id;
    db.prepare("INSERT INTO mail_accounts (user_id, provider, email, refresh_token_enc) VALUES (?, 'google', 'old@gmail.com', ?)").run(userId, seal(Buffer.from(KEY, "base64"), "1//old"));
    fake.behaviour.refresh = "revoked";
    const r = await user.call(`/api/sessions/${id}/send-card`, { to: "pal@real-mail.org", image: JPEG });
    assert.equal(r.code, "RECONNECT");
    assert.equal((await user.call("/api/me")).mail.connected, false);
    assert.equal(fake.calls.send.length, 0);
  } finally { close(); }
});

test("the message builder and the helpers on their own", () => {
  assert.equal(displayName("Love, Maya", "Shopper"), "Maya via Gift Concierge");
  assert.equal(displayName("With love from Grandma", "Shopper"), "Grandma via Gift Concierge");
  assert.equal(displayName("", "Walmart Fan"), "Fan via Gift Concierge");
  assert.equal(displayName("Walmart", "Walmart"), "A friend via Gift Concierge");
  const injected = displayName("Love,\r\nBcc: x@y.org", "Sam");
  assert.doesNotMatch(injected, /[\r\n:@<>"]/, "nothing that could end the header or read as an address");
  const quoted = buildMessage({ fromEmail: "a@gmail.com", fromName: injected, to: "b@real-mail.org", subject: "Hi", words: "Hi", signOff: "", jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  assert.equal(quoted.split("\r\n\r\n")[0].split("\r\n").filter(l => /^bcc:/i.test(l)).length, 0);
  const raw = buildMessage({ fromEmail: "a@gmail.com", fromName: displayName("Love, Zoë", "Z"), to: "b@real-mail.org", subject: "Happy birthday!", words: "Hi", signOff: "Love, Zoë", jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
  assert.match(raw, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <a@gmail\.com>\r\n/, "a non-ASCII name is encoded, on one line");
  assert.equal(cardJpeg(JPEG)?.[0], 0xff);
  assert.equal(cardJpeg("data:image/jpeg;base64,AAAA"), null);
});
