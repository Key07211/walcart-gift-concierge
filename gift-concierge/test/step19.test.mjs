// Step 19: one Send button. Sending records the time on the saved card (never the address), and the first time the
// concierge closes the chat with a line chosen by occasion, name and whether the card is saved; the model's copy has
// neither name nor address. Sending again adds no second line.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { CLOSING_FOR_MODEL, closingLine, createApp } from "../server/index.mjs";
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
function fakeClaude() {
  const requests = [];
  return { requests, messages: { create: async params => { requests.push(params); return { content: [{ type: "text", text: "Glad to help." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}
async function serve({ client = null } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null }, today: () => "2026-12-08" });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Card Sender" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => { const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, ...(await r.json()) }; };
  return { db, server, call };
}
const save = (call, id, text = "Happy day, Jordan!") => call(`/api/sessions/${id}/greeting`, { text, cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm" });

test("the closing line follows the occasion, the name and whether the card is saved", () => {
  assert.equal(closingLine({ occasion: "Birthday", name: "Jordan", onCard: true }),
    "All set. Jordan's gift is packed and the card is on its way. I hope it's a very happy birthday. Both are saved on Jordan's preference card for next time.");
  assert.equal(closingLine({ occasion: "Christmas", name: "Lily" }), "All set. Lily's gift is packed and the card is on its way. Merry Christmas to you both.");
  assert.equal(closingLine({ occasion: "Mother's Day", name: "Mom" }), "All set. Mom's gift is packed and the card is on its way. I hope she feels very loved.");
  assert.equal(closingLine({ occasion: "Father's Day", name: "Dad" }), "All set. Dad's gift is packed and the card is on its way. I hope he feels very appreciated.");
  for (const occasion of ["Valentine's Day", "Anniversary", "Wedding"]) assert.match(closingLine({ occasion, name: "Sam" }), /I hope it's a lovely day\.$/);
  assert.equal(closingLine({ occasion: "Graduation" }), "All set. Your gift is packed and the card is on its way. I hope it makes their day.");
  assert.doesNotMatch(closingLine({ occasion: "Birthday", onCard: true }), /Both are saved/, "no name: no card sentence");
});

test("sending records the time on the saved card, closes the chat once, and stores no address", async () => {
  const { db, server, call } = await serve();
  try {
    const maya = (await call("/api/sessions")).sessions.find(s => s.story?.id === "maya");
    const created = await call("/api/sessions", { story: "maya", replaces: maya.id });
    await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true });  // Maya's story chooses its top single gift
    assert.equal((await call(`/api/sessions/${created.id}/sent`, {})).status, 400, "nothing saved yet");
    await save(call, created.id);
    const first = (await call(`/api/sessions/${created.id}/sent`, {})).session;
    const closing = first.thread.filter(m => m.ui?.kind === "closing");
    assert.equal(closing.length, 1);
    assert.equal(closing[0].text, "All set. Jordan's gift is packed and the card is on its way. I hope it's a very happy birthday. Both are saved on Jordan's preference card for next time.");
    assert.ok(first.greeting.sentAt, "the card shows as sent");
    const row = db.prepare("SELECT content_json FROM messages WHERE session_id = ? AND ui_json LIKE '%closing%'").get(created.id);
    assert.equal(JSON.parse(row.content_json)[0].text, CLOSING_FOR_MODEL);
    // Changed after sending: Send again; sent again: still one closing line, a newer time.
    await save(call, created.id, "Happy day, Jordan! See you soon.");
    let { session } = await call(`/api/sessions/${created.id}`);
    assert.deepEqual([session.greeting.sentAt, session.greeting.sentBefore], [null, true]);
    const second = (await call(`/api/sessions/${created.id}/sent`, {})).session;
    assert.equal(second.thread.filter(m => m.ui?.kind === "closing").length, 1);
    assert.ok(second.greeting.sentAt && second.greeting.sentBefore === false);
    // A quiet save of the same card (Copy card, Download) keeps it sent.
    await save(call, created.id, "Happy day, Jordan! See you soon.");
    ({ session } = await call(`/api/sessions/${created.id}`));
    assert.ok(session.greeting.sentAt);
    // No address anywhere in the database.
    const everything = JSON.stringify([db.prepare("SELECT * FROM greeting_messages").all(), db.prepare("SELECT * FROM messages").all()]);
    assert.ok(!everything.includes("example.com"));
    assert.ok(db.prepare("PRAGMA table_info(greeting_messages)").all().some(c => c.name === "sent_at"));
  } finally { server.close(); }
});

test("an unsaved recipient's chat closes without the card sentence; the model's copy has no name or address", async () => {
  const claude = fakeClaude();
  const { db, server, call } = await serve({ client: claude });
  try {
    const maya = (await call("/api/sessions")).sessions.find(s => s.story?.id === "maya");
    db.prepare("UPDATE recipients SET has_card = 0 WHERE name = 'Jordan'").run();
    await save(call, maya.id);
    const { session } = await call(`/api/sessions/${maya.id}/sent`, {});
    assert.equal(session.thread.find(m => m.ui?.kind === "closing").text, "All set. Jordan's gift is packed and the card is on its way. I hope it's a very happy birthday.");
    await call(`/api/sessions/${maya.id}/messages`, { text: "Something a little cheaper, please" });
    for (let i = 0; i < 50 && !claude.requests.length; i++) await new Promise(r => setTimeout(r, 60));
    for (let i = 0; i < 50 && (await call(`/api/sessions/${maya.id}`)).session.running; i++) await new Promise(r => setTimeout(r, 60));
    const sent = JSON.stringify(claude.requests);
    assert.ok(sent.includes(CLOSING_FOR_MODEL), "the model knows the chat was closed");
    assert.ok(!sent.includes("Jordan") && !sent.includes("example.com") && !sent.includes("All set."));
  } finally { server.close(); }
});
