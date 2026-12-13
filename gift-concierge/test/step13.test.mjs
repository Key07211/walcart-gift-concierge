// Step 13: the three stories' recipients are ordinary preference cards. A new account starts with them filled in; an
// older account gets them once at sign-in; every play of a story lands on the same card without doubling anything; a
// deleted card comes back when the story is played; saved greeting cards show on the recipient's card.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));

const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

/** A stand-in for Claude that records every request and answers with one short line. */
function fakeClaude() {
  const requests = [];
  return { requests, messages: { create: async params => { requests.push(params); return { content: [{ type: "text", text: "Glad to help." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}

async function serve({ db = openDb(":memory:"), client = null } = {}) {
  const app = createApp({ db, walmart: { configured: false }, client, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async (url, body, method = body ? "POST" : "GET") => (await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined })).json();
  };
  return { db, server, signIn };
}
const userId = (db, name) => db.prepare("SELECT id FROM users WHERE name = ?").get(name).id;
/** The story's own choice, as the server's scriptedChoice makes it: the top single gift (Maya, David) or the top bundle (Michael). */
const storyChoice = storyId => research.stories.find(s => s.id === storyId).demo.choose === "single"
  ? { itemId: String({ maya: 1, michael: 2, david: 3 }[storyId] * 10 + 1), scripted: true } : { bundleIndex: 0, scripted: true };
/** What a story does at its end: choose its gift, save its card, confirm the preference card. */
async function playToEnd(call, storyId, { replaces } = {}) {
  const created = await call("/api/sessions", { story: storyId, ...(replaces ? { replaces } : {}) });
  const { session } = await call(`/api/sessions/${created.id}/choose`, storyChoice(storyId));
  const demo = research.stories.find(s => s.id === storyId).demo;
  await call(`/api/sessions/${created.id}/greeting`, { text: `Happy day, ${demo.recipient_name}!`, cardKey: demo.card.picture, from: demo.card.from, occasion: session.answers.occasion, style: "warm" });
  await call(`/api/recipients/${session.recipient.id}/confirm`, {});
  return { id: created.id, recipientId: session.recipient.id, replaced: created.replaced };
}

test("a new account starts with the three stories' preference cards, saved and filled in", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Fresh Account");
    const { recipients } = await call("/api/recipients");
    assert.deepEqual(recipients.map(r => r.name), ["Alex", "Jordan", "Lily", "Mom"], "the shopper's own cards first, then the stories in order");
    const expect = { maya: ["Jordan", "movie-space", ["11"], "birthday-warm", "Love, Maya"], michael: ["Lily", "cute-bear", ["23", "24"], "christmas-warm", "Love, Uncle Michael"],
      david: ["Mom", "metal", ["31"], "general-art-sunflowers", "Love from your son, David"] };
    for (const [storyId, [name, style, items, picture, from]] of Object.entries(expect)) {
      const r = recipients.find(x => x.name === name);
      const row = db.prepare("SELECT has_card, demo, card_style FROM recipients WHERE id = ?").get(r.id);
      assert.deepEqual({ ...row }, { has_card: 1, demo: `story:${storyId}`, card_style: style }, `${name}: saved, the story's, its design`);
      assert.deepEqual(r.story, { id: storyId, shopper: research.stories.find(s => s.id === storyId).shopper, label: research.stories.find(s => s.id === storyId).label });
      assert.ok(r.entries.length > 0 && r.entries.every(e => e.status === "active"), `${name}: entries active`);
      assert.deepEqual(r.gifts.map(g => g.itemId).sort(), items, `${name}: the story's gift`);
      assert.equal(r.cards.length, 1, `${name}: one greeting card`);
      assert.deepEqual([r.cards[0].card, r.cards[0].from, r.cards[0].text], [picture, from, `Happy day, ${name}!`]);
      assert.ok(!JSON.stringify(r).includes("example.com"), "no address anywhere on the card");
    }
    const jordan = recipients.find(r => r.name === "Jordan");
    const has = (section, value) => jordan.entries.some(e => e.section === section && e.value === value);
    assert.ok(has("likes", "Accessories (Gaming)") && has("dislikes", "no headsets, he has too many") && has("notes", "Loves gaming and streetwear.") && has("dates", "Birthday around December 10"));
    // Each Demo chat belongs to its card.
    for (const s of (await call("/api/sessions")).sessions) assert.equal((await call(`/api/sessions/${s.id}`)).session.recipient.story.id, s.story.id);
  } finally { server.close(); }
});

test("an older account gets its story cards once at sign-in, with nothing doubled; a card deleted later stays deleted", async () => {
  const { db, server, signIn } = await serve();
  try {
    await signIn("Older Account");
    const id = userId(db, "Older Account");
    // Back to how such an account looked: the stories' recipients unsaved, their entries waiting, no story marks.
    db.prepare("UPDATE recipients SET demo = NULL, has_card = 0, card_style = NULL WHERE user_id = ? AND demo LIKE 'story:%'").run(id);
    db.prepare("UPDATE card_entries SET status = 'pending' WHERE user_id = ? AND recipient_id IN (SELECT id FROM recipients WHERE user_id = ? AND name != 'Alex')").run(id, id);
    db.prepare("UPDATE users SET story_cards = 0 WHERE id = ?").run(id);
    const counts = () => db.prepare(`SELECT (SELECT COUNT(*) FROM recipients WHERE user_id = ?) AS recipients, (SELECT COUNT(*) FROM card_entries WHERE user_id = ?) AS entries,
      (SELECT COUNT(*) FROM gifts WHERE user_id = ?) AS gifts`).get(id, id, id);
    const before = { ...counts() };
    let call = await signIn("Older Account");
    const cards = (await call("/api/recipients")).recipients;
    assert.deepEqual(cards.map(r => r.name), ["Alex", "Jordan", "Lily", "Mom"]);
    assert.deepEqual(cards.slice(1).map(r => [r.story.id, r.cardStyle, r.entries.every(e => e.status === "active"), r.cards.length]),
      [["maya", "movie-space", true, 1], ["michael", "cute-bear", true, 1], ["david", "metal", true, 1]]);
    assert.deepEqual({ ...counts() }, before, "nothing added, nothing doubled");
    call = await signIn("Older Account");
    await call("/api/me");
    assert.deepEqual({ ...counts() }, before, "signing in again changes nothing");
    await call(`/api/recipients/${cards[1].id}`, undefined, "DELETE");
    call = await signIn("Older Account");
    assert.deepEqual((await call("/api/recipients")).recipients.map(r => r.name), ["Alex", "Lily", "Mom"], "a deleted story card is not brought back at sign-in");
  } finally { server.close(); }
});

test("every play lands on the same card: no second gift, greeting card or entry, and the shopper's changes stay", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Many Plays");
    const id = userId(db, "Many Plays");
    const jordan = (await call("/api/recipients")).recipients.find(r => r.name === "Jordan");
    // The shopper changes the card: a design of their own, one entry removed and one added.
    await call(`/api/recipients/${jordan.id}`, { cardStyle: "cute-bear" }, "PATCH");
    const watches = jordan.entries.find(e => e.value.startsWith("Watches"));
    await call(`/api/entries/${watches.id}`, { status: "removed" }, "PATCH");
    await call(`/api/recipients/${jordan.id}/entries`, { section: "likes", value: "Retro sneakers" });
    const entriesBefore = (await call(`/api/recipients/${jordan.id}`)).recipient.entries.map(e => e.value).sort();
    let current = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya").id;
    // Played from the card (no chat named) twice, then replayed from its chat.
    for (const replaces of [null, null, "current"]) {
      const played = await playToEnd(call, "maya", { replaces: replaces ? current : null });
      assert.equal(played.recipientId, jordan.id, "the same card");
      assert.equal(played.replaced, current, "the earlier chat made way");
      current = played.id;
    }
    const r = (await call(`/api/recipients/${jordan.id}`)).recipient;
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recipients WHERE user_id = ? AND name = 'Jordan'").get(id).n, 1, "one Jordan");
    assert.deepEqual(r.gifts.map(g => g.itemId).sort(), ["11"], "the story's gift once");
    assert.equal(r.cards.length, 1, "one greeting card");
    assert.equal(r.cards[0].sessionId, current);
    assert.deepEqual(r.entries.map(e => e.value).sort(), entriesBefore, "the removed entry stays removed, the added one stays");
    assert.ok(r.entries.every(e => e.status === "active"), "nothing left waiting");
    assert.equal(r.cardStyle, "cute-bear", "the shopper's design stays");
    assert.equal((await call("/api/sessions")).sessions.filter(s => s.story.id === "maya").length, 1, "one Maya chat");
    assert.equal((await call("/api/sessions")).sessions.find(s => s.id === current).demo, true, "it keeps the Demo mark");
  } finally { server.close(); }
});

test("a chat with something of the shopper's own is kept when the story is played again", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Own Choice");
    const maya = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya");
    // Not the story's own choice (its top single gift, 11): the shopper's own.
    await call(`/api/sessions/${maya.id}/choose`, { itemId: "12" });
    const played = await playToEnd(call, "maya");
    assert.equal(played.replaced, null);
    assert.equal((await call("/api/sessions")).sessions.filter(s => s.story.id === "maya").length, 2);
  } finally { server.close(); }
});

test("a deleted story card comes back, saved, when the story is played to its end", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Card Deleter");
    const jordan = (await call("/api/recipients")).recipients.find(r => r.name === "Jordan");
    await call(`/api/recipients/${jordan.id}`, undefined, "DELETE");
    assert.ok(!(await call("/api/recipients")).recipients.some(r => r.story?.id === "maya"));
    const created = await call("/api/sessions", { story: "maya" });
    const waiting = (await call(`/api/sessions/${created.id}`)).session.recipient;
    assert.equal(waiting.hasCard, false, "not a saved card until the story ends");
    assert.ok(!(await call("/api/recipients")).recipients.some(r => r.story?.id === "maya"));
    await call(`/api/sessions/${created.id}/choose`, storyChoice("maya"));
    await call(`/api/sessions/${created.id}/greeting`, { text: "Happy day, Jordan!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });
    await call(`/api/recipients/${waiting.id}/confirm`, {});
    const back = (await call("/api/recipients")).recipients.find(r => r.story?.id === "maya");
    assert.equal(back.id, waiting.id);
    assert.equal(back.cardStyle, "movie-space");
    assert.deepEqual(back.gifts.map(g => g.itemId).sort(), ["11"]);
    assert.equal(back.cards.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recipients WHERE user_id = ? AND demo = 'story:maya'").get(userId(db, "Card Deleter")).n, 1);
  } finally { server.close(); }
});

test("greeting cards: only saved ones count, the latest per chat; older rows with a From line count as saved", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gc-db-")), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE gift_sessions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, recipient_id INTEGER, brief_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running');
    CREATE TABLE greeting_messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, occasion TEXT NOT NULL, style TEXT NOT NULL, body TEXT NOT NULL, item_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), card_key TEXT, sign_off TEXT);
    INSERT INTO greeting_messages (session_id, occasion, style, body, sign_off) VALUES (1, 'Birthday', 'warm', 'Draft', NULL), (1, 'Birthday', 'warm', 'Saved', 'Love, Sam');`);
  old.close();
  const upgraded = openDb(file);
  assert.deepEqual(upgraded.prepare("SELECT body, saved FROM greeting_messages ORDER BY id").all().map(r => [r.body, r.saved]), [["Draft", 0], ["Saved", 1]]);
  upgraded.prepare("INSERT INTO greeting_messages (session_id, occasion, style, body) VALUES (1, 'Birthday', 'warm', 'Later draft')").run();
  upgraded.close();
  const again = openDb(file);
  assert.equal(again.prepare("SELECT saved FROM greeting_messages WHERE body = 'Later draft'").get().saved, 0, "the backfill runs only when the column arrives");
  again.close();

  const { server, signIn } = await serve();
  try {
    const call = await signIn("Card Saver");
    const alex = (await call("/api/recipients")).recipients.find(r => r.name === "Alex");
    assert.equal(alex.cards.length, 0, "a card with no saved greeting card has none");
    const jordan = (await call("/api/recipients")).recipients.find(r => r.name === "Jordan");
    const maya = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya");
    for (const words of ["First words", "Second words"]) {
      await call(`/api/sessions/${maya.id}/greeting`, { text: words, cardKey: "birthday-minimal", from: "Love, M", occasion: "Birthday", style: "minimal" });
    }
    const cards = (await call(`/api/recipients/${jordan.id}`)).recipient.cards;
    assert.equal(cards.length, 1, "the latest per chat");
    assert.deepEqual([cards[0].text, cards[0].card, cards[0].from], ["Second words", "birthday-minimal", "Love, M"]);
    await call(`/api/sessions/${maya.id}`, undefined, "DELETE");
    assert.equal((await call(`/api/recipients/${jordan.id}`)).recipient.cards.length, 0, "deleting the chat takes its card away");
  } finally { server.close(); }
});

test("an ordinary chat still makes a preference card only when the shopper saves it", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Ordinary Shopper");
    const id = userId(db, "Ordinary Shopper");
    // A finished brief for someone new, written straight in: the chat attaches a new, unsaved recipient.
    const created = await call("/api/sessions", {});
    const answers = { ...research.stories[0].answers, recipient_name: "Sam", story_id: undefined };
    delete answers.story_id;
    db.prepare("UPDATE gift_sessions SET brief_json = ? WHERE id = ?").run(JSON.stringify(answers), created.id);
    const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship) VALUES (?, 'Sam', 'Friend')").run(id).lastInsertRowid);
    db.prepare("UPDATE gift_sessions SET recipient_id = ?, status = 'ready' WHERE id = ?").run(recipientId, created.id);
    db.prepare("INSERT INTO session_products (session_id, item_id, product_json) VALUES (?, '99', ?)").run(created.id, JSON.stringify(product(99)));
    await call(`/api/sessions/${created.id}/choose`, { itemId: "99" });
    let sam = db.prepare("SELECT has_card, demo FROM recipients WHERE id = ?").get(recipientId);
    assert.deepEqual({ ...sam }, { has_card: 0, demo: null }, "no card until Save card");
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM card_entries WHERE recipient_id = ? AND status = 'pending'").get(recipientId).n > 0, "entries wait for the shopper");
    assert.deepEqual(db.prepare("SELECT value, source, status FROM card_entries WHERE recipient_id = ? AND section = 'owns'").all(recipientId).map(r => `${r.value}|${r.source}|${r.status}`),
      ["Item 99|gift|pending"], "the gift waits under Already has with the other suggestions; the chat's own words are not read for it");
    await call(`/api/sessions/${created.id}/greeting`, { text: "Enjoy!", cardKey: "birthday-warm", from: "Love, O", occasion: "Birthday", style: "warm" });
    await call(`/api/recipients/${recipientId}/confirm`, {});
    const card = (await call(`/api/recipients/${recipientId}`)).recipient;
    assert.equal(card.hasCard, true);
    assert.equal(card.story, null);
    assert.deepEqual(card.cards.map(c => c.text), ["Enjoy!"], "the saved greeting card shows on the preference card");
  } finally { server.close(); }
});

// JJ: "Already has" holds what the story says the recipient has, and every gift given.
const owns = r => r.entries.filter(e => e.section === "owns").map(e => `${e.value}|${e.source}|${e.status}`).sort();

test("a story's card lists under Already has what the story says and the gifts given, saved, once", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Already Has");
    const cards = Object.fromEntries((await call("/api/recipients")).recipients.filter(r => r.story).map(r => [r.story.id, r]));
    assert.deepEqual(owns(cards.maya), ["Headsets (he has too many)|questionnaire|active", "Item 11|gift|active"]);
    assert.deepEqual(owns(cards.michael), ["Item 23|gift|active", "Item 24|gift|active"]);
    assert.deepEqual(owns(cards.david), ["Item 31|gift|active"]);
    assert.ok(Object.values(cards).every(r => r.entries.every(e => e.status === "active")), "nothing waiting");
    // Played again (from the card, and from its chat): nothing doubles.
    let current = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya").id;
    for (const replaces of [null, "current"]) current = (await playToEnd(call, "maya", { replaces: replaces ? current : null })).id;
    const after = (await call(`/api/recipients/${cards.maya.id}`)).recipient;
    assert.deepEqual(owns(after), owns(cards.maya));
    // Choosing again in the same chat: that chat's gift entries change with it.
    await call(`/api/sessions/${current}/choose`, { itemId: "12" });
    assert.deepEqual(owns((await call(`/api/recipients/${cards.maya.id}`)).recipient), ["Headsets (he has too many)|questionnaire|active", "Item 12|gift|active"]);
    // A deleted chat takes its gift entries with it; what the story said stays.
    await call(`/api/sessions/${current}`, undefined, "DELETE");
    assert.deepEqual(owns((await call(`/api/recipients/${cards.maya.id}`)).recipient), ["Headsets (he has too many)|questionnaire|active"]);
  } finally { server.close(); }
});

test("a removed gift entry stays removed when the story plays again", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Removes A Gift");
    // Michael's story chooses a bundle of two: one gift entry removed, the other stays, and the replay brings back neither twice.
    const lily = (await call("/api/recipients")).recipients.find(r => r.story?.id === "michael");
    await call(`/api/entries/${lily.entries.find(e => e.value === "Item 23").id}`, { status: "removed" }, "PATCH");
    await playToEnd(call, "michael");
    assert.deepEqual(owns((await call(`/api/recipients/${lily.id}`)).recipient), ["Item 24|gift|active"]);
  } finally { server.close(); }
});

test("story cards made before Already has get its entries at sign-in, every time without doubling, never undoing a removal", async () => {
  const { db, server, signIn } = await serve();
  try {
    await signIn("Before Owns");
    const id = userId(db, "Before Owns");
    db.prepare("DELETE FROM card_entries WHERE user_id = ? AND section = 'owns'").run(id);
    let call = await signIn("Before Owns");
    const cards = () => call("/api/recipients").then(j => Object.fromEntries(j.recipients.filter(r => r.story).map(r => [r.story.id, owns(r)])));
    const first = await cards();
    assert.deepEqual(first, { maya: ["Headsets (he has too many)|questionnaire|active", "Item 11|gift|active"],
      michael: ["Item 23|gift|active", "Item 24|gift|active"], david: ["Item 31|gift|active"] });
    call = await signIn("Before Owns");
    assert.deepEqual(await cards(), first, "again: no doubles");
    const headsets = db.prepare("SELECT id FROM card_entries WHERE user_id = ? AND value = 'Headsets (he has too many)'").get(id).id;
    await call(`/api/entries/${headsets}`, { status: "removed" }, "PATCH");
    call = await signIn("Before Owns");
    assert.ok(!(await cards()).maya.some(v => v.startsWith("Headsets")), "a removal stays");
  } finally { server.close(); }
});

test("the name and the address stay off the model's messages when a story's card is in play", async () => {
  const claude = fakeClaude();
  const { server, signIn } = await serve({ client: claude });
  try {
    const call = await signIn("Private Player");
    const played = await playToEnd(call, "maya");
    await call(`/api/sessions/${played.id}/messages`, { text: "Something a little cheaper, please" });
    const settle = () => new Promise(r => setTimeout(r, 60));
    for (let i = 0; i < 50 && !claude.requests.length; i++) await settle();
    for (let i = 0; i < 50 && (await call(`/api/sessions/${played.id}`)).session.running; i++) await settle();
    assert.ok(claude.requests.length > 0);
    const sent = JSON.stringify(claude.requests);
    assert.ok(!sent.includes("Jordan") && !sent.includes("example.com") && !sent.includes("Happy day"), "no name, no address, no card words");
  } finally { server.close(); }
});
