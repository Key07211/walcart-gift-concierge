// Step 10: a story plays to the end. Its demo block, the scripted choice (no Claude), the finished card, the made-up
// address, replays that leave no duplicate gift history, the seeded Demo chats in their end state, and privacy.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { isExampleAddress } from "../web/mail.js";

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

async function serve({ client = null } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  };
  return { db, server, signIn };
}
const settle = () => new Promise(r => setTimeout(r, 60));

test("each story's demo block is read, and the name joins the acted-out answers", async () => {
  const story = id => research.stories.find(s => s.id === id);
  assert.deepEqual(story("maya").demo, { recipient_name: "Jordan", choose: "single", card_style: "movie-space", owns: ["Headsets (he has too many)"], card: { picture: "birthday-warm", from: "Love, Maya", to: "jordan.ellis@example.com" } });
  assert.deepEqual(story("michael").demo, { recipient_name: "Lily", choose: "bundle", card_style: "cute-bear", owns: [], card: { picture: "christmas-warm", from: "Love, Uncle Michael", to: "lily.and.family@example.com" } });
  assert.deepEqual(story("david").demo, { recipient_name: "Mom", choose: "single", card_style: "metal", owns: [], card: { picture: "general-art-sunflowers", from: "Love from your son, David", to: "mom.carter@example.com" } });
  assert.equal(story("maya").answers.recipient_name, "Jordan");
  assert.equal(story("michael").answers.recipient_name, "Lily");
  assert.equal(story("david").answers.recipient_name, "Mom");
  const raw = JSON.parse(fs.readFileSync(new URL("../research/stories.json", import.meta.url), "utf8"));
  assert.match(raw._source, /'demo' block/, "listed as a local addition");
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Demo Reader");
    const { stories } = await call("/api/stories");
    assert.deepEqual(stories.find(s => s.id === "david").demo, { recipientName: "Mom", choose: "single", cardStyle: "metal", card: story("david").demo.card });
  } finally { server.close(); }
});

test("the story's own choice calls no Claude, the card takes the story's picture and From line, and none of it counts as the shopper's own", async () => {
  const claude = fakeClaude();
  const { db, server, signIn } = await serve({ client: claude });
  try {
    const call = await signIn("Scripted Chooser");
    const before = claude.requests.length;
    const created = await call("/api/sessions", { story: "maya" });
    // The top single gift, chosen by the story (Maya's story chooses "single").
    const chosen = (await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true })).session;
    await settle();
    assert.equal(claude.requests.length, before, "no Claude call for the story's own choice");
    assert.deepEqual(chosen.choice.itemIds, ["11"]);
    assert.equal(chosen.choice.bundle, false);
    assert.equal(chosen.running, false);
    // The story sets its picture and From line and saves the card.
    const words = "Happy day, Jordan!";
    const saved = (await call(`/api/sessions/${created.id}/greeting`, { text: words, cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" })).greeting;
    assert.equal(saved.card, "birthday-warm");
    assert.equal(saved.from, "Love, Maya");
    assert.equal((await call(`/api/sessions/${created.id}`)).session.ownContent, false, "the story's choice and card are not the shopper's own");
    // A different card is the shopper's own.
    await call(`/api/sessions/${created.id}/greeting`, { text: words, cardKey: "birthday-minimal", from: "Love, Maya", occasion: "Birthday", style: "warm" });
    assert.equal((await call(`/api/sessions/${created.id}`)).session.ownContent, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gifts WHERE session_id = ?").get(created.id).n, 1);
  } finally { server.close(); }
});

test("choose: \"single\" chooses the top single gift", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Single Chooser");
    const david = (await call("/api/sessions")).sessions.find(s => s.story.id === "david");
    const session = (await call(`/api/sessions/${david.id}`)).session;
    assert.deepEqual(session.choice.itemIds, ["31"], "the seeded chat chose David's top single gift");
    assert.equal(session.choice.bundle, false);
  } finally { server.close(); }
});

test("the seeded Demo chats arrive finished: gift chosen, card set by the script, nothing of the shopper's own", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Seeded Viewer");
    const sessions = (await call("/api/sessions")).sessions;
    const expect = { maya: [["11"], "birthday-warm", "Love, Maya", "Jordan"], michael: [["23", "24"], "christmas-warm", "Love, Uncle Michael", "Lily"],
      david: [["31"], "general-art-sunflowers", "Love from your son, David", "Mom"] };
    for (const [id, [items, card, from, name]] of Object.entries(expect)) {
      const row = sessions.find(s => s.story.id === id);
      assert.equal(row.ownContent, false, `${id}: Replay story will not ask`);
      const { session } = await call(`/api/sessions/${row.id}`);
      assert.deepEqual(session.choice.itemIds, items, `${id}: chosen`);
      assert.equal(session.greeting.card, card, `${id}: picture`);
      assert.equal(session.greeting.from, from, `${id}: From line`);
      assert.equal(session.greeting.text, `Happy day, ${name}!`, `${id}: the prepared words`);
      assert.equal(session.recipient.name, name);
    }
  } finally { server.close(); }
});

test("replays leave no duplicate gift history and no pile of recipients", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Many Replays");
    const userId = db.prepare("SELECT id FROM users WHERE name = ?").get("Many Replays").id;
    // Gifts that came from chats (the demo person Alex arrives with a history of his own).
    const gifts = () => db.prepare("SELECT COUNT(*) AS n FROM gifts WHERE user_id = ? AND session_id IS NOT NULL").get(userId).n;
    const jordans = () => db.prepare("SELECT COUNT(*) AS n FROM recipients WHERE user_id = ? AND name = 'Jordan'").get(userId).n;
    const start = gifts();
    assert.equal(start, 4, "1 + 2 + 1 from the three seeded chats (Maya and David a single gift, Michael a bundle of two)");
    let current = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya").id;
    for (let i = 0; i < 3; i++) {
      const created = await call("/api/sessions", { story: "maya", replaces: current });
      await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true });
      current = created.id;
      assert.equal(gifts(), start, `replay ${i + 1}: the old chat's gift went with it`);
      assert.equal(jordans(), 1, `replay ${i + 1}: one Jordan`);
    }
  } finally { server.close(); }
});

test("the made-up addresses are on reserved example domains; real domains are not", () => {
  for (const address of ["jordan.ellis@example.com", "lily.and.family@example.com", "mom.carter@example.com", "a@example.org", "a@example.net", "a@mail.example.com",
    "a@shop.example", "a@x.test", "a@nowhere.invalid", "A@EXAMPLE.COM"]) assert.equal(isExampleAddress(address), true, address);
  for (const address of ["a@gmail.com", "a@example.co", "a@myexample.com", "a@example.com.au", "a@testing.com", "a@test.io", "", "not an address"]) assert.equal(isExampleAddress(address), false, address);
});

test("the name and the address never reach the model", async () => {
  const claude = fakeClaude();
  const { db, server, signIn } = await serve({ client: claude });
  try {
    const call = await signIn("Privacy Check");
    const created = await call("/api/sessions", { story: "maya" });
    await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true });  // Maya's story chooses its top single gift
    await call(`/api/sessions/${created.id}/greeting`, { text: "Happy day, Jordan!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });
    // A chat turn afterwards sends the whole conversation to the model.
    await call(`/api/sessions/${created.id}/messages`, { text: "Something a little cheaper, please" });
    for (let i = 0; i < 50 && !claude.requests.length; i++) await settle();
    for (let i = 0; i < 50 && (await call(`/api/sessions/${created.id}`)).session.running; i++) await settle();
    assert.ok(claude.requests.length > 0, "the model was asked");
    const sent = JSON.stringify(claude.requests);
    assert.ok(!sent.includes("Jordan"), "no name");
    assert.ok(!sent.includes("example.com"), "no address");
    const stored = db.prepare("SELECT content_json FROM messages WHERE session_id = ? AND phase = 'main'").all(created.id).map(m => m.content_json).join("\n");
    assert.ok(!stored.includes("Jordan"));
  } finally { server.close(); }
});
