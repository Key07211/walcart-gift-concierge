// Step 31: the preference card's sections, and what happens when they disagree. No browser, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { cardFilterPhrases, cardView, covers, entryHeads, entryWords } from "../server/card-view.mjs";
import { addEntry, applyChanges, cardViewFor, setPaused } from "../server/cards.mjs";
import { createRunContext, runTool as runToolRaw } from "../server/tools.mjs";
const runTool = async (ctx, name, input) => JSON.parse((await runToolRaw(ctx, name, input)).content);
import { SYSTEM_PROMPT, buildFirstMessage } from "../server/agent.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const limits = { agentTurns: 8, walmartCallsPerRun: 12, runSeconds: 45 };
const TODAY = "2026-12-08";

let nextId = 1;
const entry = (section, value, extra = {}) => ({ id: nextId++, section, value, source: "questionnaire", status: "active", date: "2026-12-06 10:00:00", ...extra });
/** Jordan's card as it is today (the spec's S-6). */
function jordan() {
  nextId = 1;
  return [
    entry("likes", "Streetwear", { source: "shopper_said" }), entry("likes", "Watches, analog style", { source: "shopper_said" }),
    entry("likes", "Streetwear (Fashion & accessories)"), entry("likes", "Watches (Fashion & accessories)"),
    entry("likes", "High-top sneakers (Converse style)", { source: "inferred", status: "pending" }),
    entry("dislikes", "Headsets"),
    entry("owns", "Digital watch"), entry("owns", "Headsets (many)"),
    entry("owns", "Converse Men's Casual and Dress High Top Sneaker", { source: "gift", date: "2026-12-07 18:00:00" }),
    entry("dates", "Birthday on December 18", { dateKind: "birthday", dateMonth: 12, dateDay: 18 }),
    entry("notes", "Don't give watches again for a while", { source: "inferred" })
  ];
}
const find = (view, section, start) => view.sections[section].find(i => i.value.startsWith(start));

test("the words and heads of an entry, and covers: plurals, parentheses, several Avoid phrases", () => {
  assert.deepEqual(entryWords("Watches (Fashion & accessories)"), ["watches"]);
  assert.deepEqual(entryWords("Headsets (many)"), ["headsets"]);
  assert.deepEqual(entryWords("No gifts with any scented candles"), ["scented", "candles"]);
  assert.deepEqual(entryHeads("Watches, analog style", "likes"), [["watches"]]);
  assert.deepEqual(entryHeads("headsets, digital watch; mugs", "dislikes"), [["headsets"], ["digital", "watch"], ["mugs"]]);
  assert.ok(covers("Watches", "Digital watch"), "a plural covers its singular");
  assert.ok(!covers("Digital watch", "Watches, analog style"));
  assert.ok(covers("Watch", "Watches (Fashion & accessories)"));
  assert.ok(covers("headsets, digital watch", "Wireless headset with digital watch display", "dislikes"), "every phrase");
  assert.ok(!covers("headsets, digital watch", "Wireless headset", "dislikes"));
});

test("cardView on Jordan's card: three likes, sneakers paused by the gift, watches has one, headsets has it and also in Avoid, no conflict", () => {
  const view = cardView(jordan(), TODAY);
  assert.deepEqual(view.sections.likes.map(i => i.value), ["Streetwear", "Watches, analog style", "High-top sneakers (Converse style)"]);
  assert.deepEqual(find(view, "likes", "Streetwear").ids, [1, 3], "joined, the shopper's wording shown on a tie");
  assert.deepEqual(find(view, "likes", "Watches").ids, [2, 4], "the more specific wording shown");
  const sneakers = find(view, "likes", "High-top");
  assert.equal(sneakers.marks.paused, "You gave one, December 2026");
  assert.equal(sneakers.pending, true);
  assert.deepEqual(find(view, "likes", "Watches").marks, { has: ["Digital watch"] });
  assert.equal(find(view, "dislikes", "Headsets").marks.hasIt, true);
  assert.equal(find(view, "owns", "Headsets").marks.alsoInAvoid, true);
  assert.ok(view.sections.likes.every(l => !l.marks.conflict));
  assert.equal(view.summary.likes.line, "3 items");
  assert.equal(view.summary.likes.paused, 1);
  assert.equal(view.summary.likes.toSettle, 0);
  assert.equal(view.summary.dislikes.line, "Headsets");
  assert.equal(view.summary.owns.line, "3 things");
  assert.equal(view.summary.dates.line, "Birthday in 10 days");
  assert.equal(view.summary.notes.line, "1 note");
  assert.equal(view.summary.likes.pending, true);
  // The filter: kept Avoid and Already has; the paused sneakers like is only a suggestion, so not in it.
  assert.deepEqual(cardFilterPhrases(view), ["Headsets", "digital watch", "headsets", "converse men casual dress high top sneaker"]);
});

test("each rule on its own", () => {
  nextId = 100;
  // Rule 1: the same thing twice in a section is one item.
  let v = cardView([entry("owns", "Candles"), entry("owns", "Candle")], TODAY);
  assert.equal(v.sections.owns.length, 1);
  // Rule 2, both ways: an Avoid as broad as the like, or broader, is a conflict.
  v = cardView([entry("likes", "Digital watch"), entry("dislikes", "watches")], TODAY);
  assert.equal(v.sections.likes[0].marks.conflict.phrase, "watches");
  v = cardView([entry("dislikes", "candles"), entry("likes", "Candles")], TODAY);
  assert.ok(v.sections.likes[0].marks.conflict);
  assert.equal(v.summary.likes.toSettle, 1);
  // Rule 3, both ways: an Avoid narrower than the like is an exception, not a conflict.
  v = cardView([entry("likes", "Watches"), entry("dislikes", "digital watch")], TODAY);
  assert.equal(v.sections.likes[0].marks.conflict, undefined);
  v = cardView([entry("dislikes", "scented candles"), entry("likes", "Candles")], TODAY);
  assert.equal(v.sections.likes[0].marks.conflict, undefined);
  // Rule 4: a gift of that kind pauses the like; after a resume it does not; a later gift pauses it again.
  const gift = (d) => entry("owns", "Ceramic coffee mug set", { source: "gift", date: d });
  v = cardView([entry("likes", "Coffee mug"), gift("2026-11-02 10:00:00")], TODAY);
  assert.equal(v.sections.likes[0].marks.paused, "You gave one, November 2026");
  v = cardView([entry("likes", "Coffee mug", { resumedAt: "2026-11-05 10:00:00" }), gift("2026-11-02 10:00:00")], TODAY);
  assert.equal(v.sections.likes[0].marks.paused, undefined, "resumed after that gift");
  assert.deepEqual(v.sections.likes[0].marks.has, ["Ceramic coffee mug set"], "still owned");
  v = cardView([entry("likes", "Coffee mug", { resumedAt: "2026-11-05 10:00:00" }), gift("2026-11-02 10:00:00"), gift("2026-12-01 10:00:00")], TODAY);
  assert.equal(v.sections.likes[0].marks.paused, "You gave one, December 2026", "a second gift after the resume");
  // Rule 5: owned some other way: has one, not paused.
  v = cardView([entry("likes", "Board games"), entry("owns", "Catan board game")], TODAY);
  assert.deepEqual(v.sections.likes[0].marks, { has: ["Catan board game"] });
  // Rule 6, either way.
  v = cardView([entry("dislikes", "hats"), entry("owns", "Wool hat")], TODAY);
  assert.equal(v.sections.dislikes[0].marks.hasIt, true);
  assert.equal(v.sections.owns[0].marks.alsoInAvoid, true);
  v = cardView([entry("dislikes", "wool hat"), entry("owns", "Hats")], TODAY);
  assert.equal(v.sections.dislikes[0].marks.hasIt, true);
  // Rule 7: paused by hand, with its reason, until resumed.
  v = cardView([entry("likes", "Puzzles", { pausedAt: "2026-12-01 10:00:00", pauseReason: "Got three last year" })], TODAY);
  assert.equal(v.sections.likes[0].marks.paused, "Got three last year");
  assert.equal(v.summary.likes.line, "1 item");
  assert.deepEqual(cardFilterPhrases(v), ["puzzles"]);
  // A paused like that an Avoid covers is settled (paused, not a conflict); resumed, the conflict is back.
  v = cardView([entry("likes", "Candles", { pausedAt: "2026-12-01 10:00:00", pauseReason: "You asked to avoid candles" }), entry("dislikes", "candles")], TODAY);
  assert.deepEqual([v.sections.likes[0].marks.paused, v.sections.likes[0].marks.conflict], ["You asked to avoid candles", undefined]);
  v = cardView([entry("likes", "Candles", { resumedAt: "2026-12-02 10:00:00" }), entry("dislikes", "candles")], TODAY);
  assert.equal(v.sections.likes[0].marks.conflict.phrase, "candles");
});

async function serve() {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: { ...config, today: TODAY }, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Card Tester" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body, method = body ? "POST" : "GET") => { const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  const rid = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship, has_card) VALUES (?, 'Sam', 'Friend', 1)").run(user.id).lastInsertRowid);
  return { db, server, call, user, rid };
}
const values = (db, rid, section) => db.prepare("SELECT value FROM card_entries WHERE recipient_id = ? AND section = ? AND status != 'removed' ORDER BY id").all(rid, section).map(r => r.value);

test("adding by hand: a conflict stores nothing (409); each resolve; a repeat joins", async () => {
  const { db, server, call, user, rid } = await serve();
  try {
    addEntry(db, { userId: user.id, recipientId: rid, section: "likes", value: "Candles", source: "shopper_said" });
    let r = await call(`/api/recipients/${rid}/entries`, { section: "dislikes", value: "candles" });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "CARD_CONFLICT");
    assert.deepEqual([r.body.conflict.section, r.body.conflict.value, r.body.choices], ["likes", "Candles", ["pause", "remove"]]);
    assert.deepEqual(values(db, rid, "dislikes"), [], "nothing stored");
    // Pause: the Avoid entry is stored and the like is paused with the reason.
    r = await call(`/api/recipients/${rid}/entries`, { section: "dislikes", value: "candles", resolve: "pause" });
    assert.equal(r.status, 200);
    assert.deepEqual(values(db, rid, "dislikes"), ["candles"]);
    const like = r.body.recipient.view.sections.likes[0];
    assert.equal(like.marks.paused, "You asked to avoid candles");
    // A like that Avoid covers: 409 with one choice; remove takes it out of Avoid.
    r = await call(`/api/recipients/${rid}/entries`, { section: "likes", value: "Scented candles" });
    assert.equal(r.status, 409);
    assert.deepEqual([r.body.conflict.section, r.body.conflict.phrase, r.body.choices], ["dislikes", "candles", ["remove"]]);
    r = await call(`/api/recipients/${rid}/entries`, { section: "likes", value: "Scented candles", resolve: "remove" });
    assert.equal(r.status, 200);
    assert.deepEqual(values(db, rid, "dislikes"), []);
    assert.ok(values(db, rid, "likes").includes("Scented candles"));
    // Remove: the like goes.
    addEntry(db, { userId: user.id, recipientId: rid, section: "likes", value: "Mugs", source: "shopper_said" });
    r = await call(`/api/recipients/${rid}/entries`, { section: "dislikes", value: "mugs, glitter", resolve: "remove" });
    assert.equal(r.status, 200);
    assert.ok(!values(db, rid, "likes").includes("Mugs"));
    // A repeat joins the item it repeats.
    const before = values(db, rid, "likes").length;
    r = await call(`/api/recipients/${rid}/entries`, { section: "likes", value: "Scented candle (home)" });
    assert.equal(r.status, 200);
    assert.equal(r.body.joined.value, "Scented candles");
    assert.equal(values(db, rid, "likes").length, before);
    // Pause and resume by hand.
    const id = r.body.recipient.view.sections.likes.find(l => l.value === "Scented candles").id;
    assert.equal((await call(`/api/entries/${id}`, { paused: true, reason: "Has plenty" }, "PATCH")).status, 200);
    assert.equal((await call(`/api/recipients/${rid}`)).body.recipient.view.sections.likes.find(l => l.id === id).marks.paused, "Has plenty");
    await call(`/api/entries/${id}`, { paused: false }, "PATCH");
    assert.equal((await call(`/api/recipients/${rid}`)).body.recipient.view.sections.likes.find(l => l.id === id).marks.paused, undefined);
    const owns = addEntry(db, { userId: user.id, recipientId: rid, section: "owns", value: "Lamp", source: "shopper_said" }).entry.id;
    assert.equal((await call(`/api/entries/${owns}`, { paused: true }, "PATCH")).status, 400, "only likes pause");
  } finally { server.close(); }
});

function chat({ useCard = true, story = false } = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship, has_card) VALUES (?, 'Jordan', 'Partner', 1)").run(userId).lastInsertRowid);
  const answers = { relationship: "Partner", occasion: "Birthday", budget: 50, interests: ["Gaming/Accessories"], exclusions: "perfume", ...(story ? { story_id: "maya" } : {}) };
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json, status, use_card) VALUES (?, ?, ?, 'ready', ?)").run(userId, recipientId, JSON.stringify(answers), useCard ? 1 : 0).lastInsertRowid);
  const session = { id: sessionId, userId, recipientId, answers, useCard, freshMode: false };
  const add = (section, value, extra = {}) => addEntry(db, { userId, recipientId, section, value, source: "shopper_said", ...extra }).entry;
  return { db, userId, recipientId, session, add, ctx: () => createRunContext({ db, walmart: {}, momentum: {}, trendTable: [], session, limits }) };
}

test("the assistant's tool: pause, resume, a refused conflicting add, and the card it gets back", async () => {
  const c = chat();
  const candles = c.add("likes", "Candles");
  c.add("owns", "Lavender candle");
  const ctx = c.ctx();
  let out = await runTool(ctx, "update_preference_card", { target: "recipient", changes: [
    { op: "pause", entry_id: candles.id, value: "Gave candles last time" },
    { op: "add", section: "dislikes", value: "candles", source: "shopper_said" }] });
  assert.equal(out.applied[0].op, "pause");
  assert.match(out.applied[1].error, /Likes has "Candles" \(entry_id \d+\).*pause/);
  const like = out.card.likes[0];
  assert.equal(like.paused, "Gave candles last time");
  assert.deepEqual(like.has, ["Lavender candle"]);
  out = await runTool(ctx, "update_preference_card", { target: "recipient", changes: [{ op: "resume", entry_id: candles.id }] });
  assert.equal(out.card.likes[0].paused, undefined);
  c.add("dislikes", "glitter");
  out = await runTool(ctx, "update_preference_card", { target: "recipient", changes: [{ op: "add", section: "likes", value: "Glitter pens", source: "inferred" }] });
  assert.match(out.applied[0].error, /Avoid already has "glitter"/);
  assert.equal(out.card.dislikes[0].has_it, undefined);
  assert.ok(!JSON.stringify(out).includes("Jordan"), "no name");
  assert.ok(JSON.stringify((await runTool(ctx, "update_preference_card", { target: "recipient", changes: [] })).card));
});

test("the first message carries the marks; the system prompt has the order", () => {
  const c = chat();
  c.add("likes", "Watches"); c.add("owns", "Digital watch"); c.add("dislikes", "headsets"); c.add("owns", "Headsets (many)");
  const first = buildFirstMessage(c.db, c.session, research);
  const card = JSON.parse(/<preference_card>\n([\s\S]*?)\n<\/preference_card>/.exec(first)[1]);
  assert.deepEqual(card.likes[0].has, ["Digital watch"]);
  assert.equal(card.dislikes[0].has_it, true);
  assert.ok(!first.includes("Jordan"));
  assert.match(SYSTEM_PROMPT, /Avoid beats Already has, which beats\s+Likes/);
  assert.match(SYSTEM_PROMPT, /paused like/);
});

test("the search filter: a live chat with the card adds Avoid, Already has and paused heads (not suggestions); others unchanged", () => {
  const live = chat();
  live.add("dislikes", "headsets"); live.add("owns", "Digital watch");
  const paused = live.add("likes", "Board games"); setPaused(live.db, live.userId, paused.id, true, "for now");
  live.add("dislikes", "candles", { source: "inferred" });  // a suggestion: not in the filter
  const words = live.ctx().exclusions().map(w => w.join(" "));
  assert.deepEqual(words, ["perfume", "headsets", "digital watch", "board games"]);
  const notCard = chat({ useCard: false });
  notCard.add("dislikes", "headsets");
  assert.deepEqual(notCard.ctx().exclusions().map(w => w.join(" ")), ["perfume"]);
  const story = chat({ story: true });
  story.add("dislikes", "headsets"); story.add("owns", "Digital watch");
  assert.deepEqual(story.ctx().exclusions().map(w => w.join(" ")), ["perfume"], "a story keeps today's filter");
  assert.equal(cardViewFor(live.db, live.userId, live.recipientId, TODAY).sections.likes[0].marks.paused, "for now");
});

test("the new columns are added to an existing database without losing rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-step31-"));
  const file = path.join(dir, "old.sqlite");
  try {
    let db = openDb(file);
    const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Old')").run().lastInsertRowid);
    const rid = Number(db.prepare("INSERT INTO recipients (user_id, name) VALUES (?, 'Old friend')").run(userId).lastInsertRowid);
    addEntry(db, { userId, recipientId: rid, section: "likes", value: "Tea", source: "shopper_said" });
    for (const col of ["paused_at", "pause_reason", "resumed_at"]) db.exec(`ALTER TABLE card_entries DROP COLUMN ${col}`);
    db.close();
    db = openDb(file);
    const cols = db.prepare("PRAGMA table_info(card_entries)").all().map(c => c.name);
    assert.ok(["paused_at", "pause_reason", "resumed_at"].every(c => cols.includes(c)));
    assert.deepEqual(db.prepare("SELECT value FROM card_entries").all().map(r => r.value), ["Tea"]);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
