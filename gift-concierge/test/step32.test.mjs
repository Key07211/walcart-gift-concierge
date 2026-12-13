// Step 32: chat interests follow the card, tighter card writes after Save, one birthday. No browser, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { cardView, setAsideInterests } from "../server/card-view.mjs";
import { addEntry, applyChanges, cardWriteGuard, draftFromAnswers } from "../server/cards.mjs";
import { nextAsk } from "../server/intake.mjs";
import { buildFirstMessage } from "../server/agent.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const TODAY = "2026-12-09";
let nextId = 1;
const entry = (section, value, extra = {}) => ({ id: nextId++, section, value, source: "shopper_said", status: "active", date: "2026-12-06 10:00:00", ...extra });
const W = "Fashion & accessories/Watches", S = "Fashion & accessories/Streetwear";

test("setAsideInterests: what the card avoids or pauses is set aside; owned things and suggestions are not", () => {
  // Avoid broader than the interest: set aside, with the Avoid reason.
  let v = cardView([entry("dislikes", "watches")], TODAY);
  assert.deepEqual(setAsideInterests(v, [W, S]), { interests: [S], customInterest: null, setAside: [{ label: "Watches", why: "avoid", reason: "On the Avoid list" }] });
  // Avoid narrower: kept.
  v = cardView([entry("dislikes", "digital watch")], TODAY);
  assert.deepEqual(setAsideInterests(v, [W]).interests, [W]);
  // Paused by hand: its pause text.
  v = cardView([entry("likes", "Watches, analog style", { pausedAt: "2026-12-08 10:00:00", pauseReason: "Has plenty" })], TODAY);
  assert.deepEqual(setAsideInterests(v, [W, S]).setAside, [{ label: "Watches", why: "paused", reason: "Has plenty" }]);
  // Paused by a gift.
  v = cardView([entry("likes", "Watches"), entry("owns", "Men's analog watch", { source: "gift", date: "2026-12-07 10:00:00" })], TODAY);
  assert.deepEqual(setAsideInterests(v, [W]).setAside, [{ label: "Watches", why: "paused", reason: "You gave one, December 2026" }]);
  // A conflict (a like the Avoid covers, not paused): on the Avoid list.
  v = cardView([entry("likes", "Watches"), entry("dislikes", "watch")], TODAY);
  assert.equal(setAsideInterests(v, [W]).setAside[0].reason, "On the Avoid list");
  // "Has one" stays an interest.
  v = cardView([entry("likes", "Watches"), entry("owns", "Digital watch")], TODAY);
  assert.deepEqual(setAsideInterests(v, [W]), { interests: [W], customInterest: null, setAside: [] });
  // Free text with several parts: each judged; what is left joined again, or dropped.
  v = cardView([entry("dislikes", "candles; board games")], TODAY);
  assert.deepEqual(setAsideInterests(v, [], "candles, hiking, board games"), { interests: [], customInterest: "hiking", setAside: [{ label: "candles", why: "avoid", reason: "On the Avoid list" }, { label: "board games", why: "avoid", reason: "On the Avoid list" }] });
  assert.equal(setAsideInterests(v, [], "candles").customInterest, null, "nothing left");
  // Nothing left at all.
  v = cardView([entry("dislikes", "watches, streetwear")], TODAY);
  assert.deepEqual(setAsideInterests(v, [W, S]).interests, []);
  // Suggestions not yet kept are ignored.
  v = cardView([entry("dislikes", "watches", { status: "pending", source: "inferred" }), entry("likes", "Streetwear", { status: "pending", pausedAt: "2026-12-08 10:00:00", pauseReason: "x" })], TODAY);
  assert.deepEqual(setAsideInterests(v, [W, S]).interests, [W, S]);
});

async function serve() {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: { ...config, today: TODAY }, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Interest Tester" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body, method = body ? "POST" : "GET") => { const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  return { db, server, call, user };
}
const brief = (db, id) => JSON.parse(db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json);

test("a chat started from a card: the set-aside interest leaves the brief, _card_skipped is kept (never for the model); not without the card, nor for a story", async () => {
  const { db, server, call, user } = await serve();
  try {
    const alex = (await call("/api/recipients")).body.recipients.find(r => r.name === "Alex");
    // Avoid "watches" on Alex's card (the like is paused with it).
    const r = await call(`/api/recipients/${alex.id}/entries`, { section: "dislikes", value: "watches", resolve: "pause" });
    assert.equal(r.status, 200);
    const { id } = (await call("/api/sessions", { recipientId: alex.id })).body;
    let b = brief(db, id);
    assert.deepEqual(b.interests, [S]);
    assert.deepEqual(b._card_skipped, [{ label: "Watches", why: "paused", reason: "You asked to avoid watches" }]);
    // It survives the intake's answers, shows to the page, and never reaches the model.
    await call(`/api/sessions/${id}/messages`, { answers: { occasion: "Birthday" } });
    b = brief(db, id);
    assert.ok(b._card_skipped, "kept through an intake turn");
    const view = (await call(`/api/sessions/${id}`)).body.session;
    assert.equal(view.answers._card_skipped[0].label, "Watches");
    const first = buildFirstMessage(db, { id, userId: user.id, recipientId: alex.id, answers: b, useCard: true, freshMode: false }, research);
    assert.ok(!first.includes("_card_skipped") && !/Watches"/.test(first.split("<preference_card>")[0]), "the model's brief has no set-aside interest and no _card_skipped");
    // Not using the card: unchanged.
    const plain = (await call("/api/sessions", { recipientId: alex.id, useCard: false })).body.id;
    assert.deepEqual(brief(db, plain).interests, [S, W]);
    assert.ok(brief(db, plain).interests.includes(W), "with useCard false the last brief's interests stay");
    assert.equal(brief(db, plain)._card_skipped, undefined);
    // A story chat: unchanged (its own answers).
    const story = (await call("/api/sessions", { story: "maya" })).body.id;
    assert.equal(brief(db, story)._card_skipped, undefined);
  } finally { server.close(); }
});

test("the returning question asks for interests first when none are left", () => {
  const meta = { asked: [], fieldsAsked: [], returning: true };
  const ask = nextAsk(questionnaire, { relationship: "Partner", recipient_name: "Alex", age: 22, gift_type: "Either", delivery_zip: "94704" }, meta);
  assert.equal(ask.step, "returning");
  assert.equal(ask.text, "Shopping for {name} again, how nice! Tell me what they are into right now, the occasion, your budget and when you need it.");
  assert.deepEqual(ask.fields.map(f => f.id), ["interests", "occasion", "budget", "delivery_deadline"]);
  const withInterests = nextAsk(questionnaire, { relationship: "Partner", recipient_name: "Alex", interests: [S], gift_type: "Either", delivery_zip: "94704" }, meta);
  assert.equal(withInterests.text, "Shopping for {name} again, how nice! Tell me the occasion, your budget and when you need it this time.");
  assert.ok(!withInterests.fields.some(f => f.id === "interests"));
});

function card() {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship, age, age_recorded_on, gender, has_card) VALUES (?, 'Alex', 'Partner', 22, date('now'), 'Male', 1)").run(userId).lastInsertRowid);
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json, status) VALUES (?, ?, '{}', 'ready')").run(userId, recipientId).lastInsertRowid);
  addEntry(db, { userId, recipientId, section: "owns", value: "Bestyle 7MM Cuban Chain Necklace for Men", source: "gift", status: "pending", sessionId });
  return { db, userId, recipientId, sessionId };
}

test("the guards: a like read off this chat's gift, and a note that only says who they are", () => {
  const c = card();
  const apply = changes => applyChanges(c.db, { userId: c.userId, recipientId: c.recipientId, sessionId: c.sessionId, changes });
  let out = apply([{ op: "add", section: "likes", value: "Chain necklaces", source: "inferred" }]);
  assert.equal(out[0].error, 'This like comes from the gift just chosen ("Bestyle 7MM Cuban Chain Necklace for Men"), which is already under Already has. Do not add it.');
  out = apply([{ op: "add", section: "likes", value: "Chain necklaces", source: "shopper_said" }]);
  assert.ok(!out[0].error, "the shopper's own words are not refused");
  out = apply([{ op: "add", section: "likes", value: "Board games", source: "inferred" }]);
  assert.ok(!out[0].error);
  // Another chat's gift does not count.
  assert.equal(cardWriteGuard(c.db, { userId: c.userId, recipientId: c.recipientId, sessionId: c.sessionId + 1, section: "likes", value: "Chain necklaces", source: "inferred" }), null);
  for (const note of ["Partner, age 22", "partner", "22 years old", "Male partner aged 22"]) {
    assert.equal(apply([{ op: "add", section: "notes", value: note, source: "inferred" }])[0].error, "The card already keeps their age and relationship. Do not add them.", note);
  }
  for (const note of ["Partner, prefers gold tones", "Loves cooking"]) assert.ok(!apply([{ op: "add", section: "notes", value: note, source: "inferred" }])[0].error, note);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM card_entries WHERE section = 'notes'").get().n, 2, "nothing stored for the refused notes");
});

test("one birthday: the delivery date's birthday is not added when the card has one; stories as before", () => {
  const c = card();
  const answers = { occasion: "Birthday", delivery_deadline: "2026-12-17" };
  draftFromAnswers(c.db, { userId: c.userId, recipientId: c.recipientId, sessionId: c.sessionId, answers });
  assert.deepEqual(c.db.prepare("SELECT value FROM card_entries WHERE section = 'dates'").all().map(r => r.value), ["Birthday around December 17"], "the first time it is added");
  const d = card();
  addEntry(d.db, { userId: d.userId, recipientId: d.recipientId, section: "dates", value: "Birthday on December 18", source: "shopper_said" });
  draftFromAnswers(d.db, { userId: d.userId, recipientId: d.recipientId, sessionId: d.sessionId, answers });
  assert.deepEqual(d.db.prepare("SELECT value FROM card_entries WHERE section = 'dates'").all().map(r => r.value), ["Birthday on December 18"]);
  // A removed birthday does not count.
  const e = card();
  const old = addEntry(e.db, { userId: e.userId, recipientId: e.recipientId, section: "dates", value: "His bday, March 3", source: "shopper_said" }).entry.id;
  e.db.prepare("UPDATE card_entries SET status = 'removed' WHERE id = ?").run(old);
  draftFromAnswers(e.db, { userId: e.userId, recipientId: e.recipientId, sessionId: e.sessionId, answers });
  assert.ok(e.db.prepare("SELECT value FROM card_entries WHERE section = 'dates' AND status != 'removed'").all().some(r => r.value === "Birthday around December 17"));
  // A story's card: as before.
  const s = card();
  addEntry(s.db, { userId: s.userId, recipientId: s.recipientId, section: "dates", value: "Birthday on December 18", source: "shopper_said" });
  draftFromAnswers(s.db, { userId: s.userId, recipientId: s.recipientId, sessionId: s.sessionId, answers, story: true });
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM card_entries WHERE section = 'dates'").get().n, 2);
});

test("a wristwatch or smartwatch falls under an avoided 'watches'; a watch band's own phrase still needs both words", async () => {
  const { exclusionPhrases, matchesExclusion } = await import("../server/brief.mjs");
  const phrases = exclusionPhrases({}, ["watches"]);
  assert.equal(matchesExclusion({ name: "Luxury Hip Hop Jewelry Set for Men, Iced Quartz Wristwatch, Cuban Chain" }, phrases), "watches");
  assert.equal(matchesExclusion({ name: "Kids Smartwatches with Games" }, phrases), "watches");
  assert.equal(matchesExclusion({ name: "Analog Watch, Leather Strap" }, phrases), "watches");
  assert.equal(matchesExclusion({ name: "Crossbody Sling Bag for Men" }, phrases), null);
  assert.equal(matchesExclusion({ name: "Quartz Wristwatch" }, exclusionPhrases({}, ["digital watch"])), null);
});
