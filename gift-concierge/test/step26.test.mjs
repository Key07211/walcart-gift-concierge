// Step 26: several gifts in the box, Save, and a demo Check out. No real Claude or Walmart calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));

const product = (id, price = 10) => ({ id: String(id), name: `Item ${id}`, price, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
// A prepared run: top pick 11, others 12 and 15, bundles [13, 14] and [12, 16].
const run = () => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [11, 12, 13, 14, 15, 16].map(i => ({ product: product(i), detailed: true })),
  payload: { topPick: { product: product(11), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(12), reason: "Good." }, { product: product(15), reason: "Also good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(13), product(14)], total: 20 }, { title: "Pair", reason: "Fine.", items: [product(12), product(16)], total: 20 }],
    reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

function fakeClaude() {
  const requests = [];
  return { requests, messages: { create: async params => { requests.push(params); return { content: [{ type: "text", text: "Glad to help." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}
async function serve({ client = null } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(), michael: run(), david: run() }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Box Tester" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body, method = body ? "POST" : "GET") => {
    const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const created = (await call("/api/sessions", { story: "maya" })).body;
  return { db, server, call, id: created.id };
}
const settle = () => new Promise(r => setTimeout(r, 80));
const gifts = (db, id) => db.prepare("SELECT item_id, chosen_at FROM gifts WHERE session_id = ? ORDER BY item_id").all(id);
const owns = (db, id) => db.prepare("SELECT value FROM card_entries WHERE session_id = ? AND source = 'gift' AND section = 'owns' ORDER BY value").all(id).map(r => r.value);

test("gifts go in and come out of the box; a bundle adds its items once; nothing is recorded before Save", async () => {
  const claude = fakeClaude();
  const { db, server, call, id } = await serve({ client: claude });
  try {
    const before = claude.requests.length;
    let r = await call(`/api/sessions/${id}/box`, { itemId: "11" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.box.items.map(i => i.itemId), ["11"]);
    r = await call(`/api/sessions/${id}/box`, { itemId: "12" });
    r = await call(`/api/sessions/${id}/box`, { itemId: "12" });
    assert.deepEqual(r.body.box.items.map(i => i.itemId), ["11", "12"], "the same gift is not added twice");
    r = await call(`/api/sessions/${id}/box`, { bundleIndex: 1 });
    assert.deepEqual(r.body.box.items.map(i => i.itemId), ["11", "12", "16"], "a bundle adds only what is not already in");
    assert.equal(r.body.box.items[2].bundle, "Pair");
    assert.equal(r.body.box.total, 30);
    assert.equal(r.body.box.saved, false);
    r = await call(`/api/sessions/${id}/box/11`, null, "DELETE");
    assert.deepEqual(r.body.box.items.map(i => i.itemId), ["12", "16"]);
    await settle();
    assert.deepEqual(gifts(db, id), [], "no gift history before Save");
    assert.deepEqual(owns(db, id), [], "no Already has before Save");
    assert.equal(claude.requests.length, before, "no agent run before Save");
    const s = (await call(`/api/sessions/${id}`)).body.session;
    assert.equal(s.choice, null);
    assert.deepEqual(s.box.items.map(i => i.itemId), ["12", "16"], "kept on the server: a reload shows the box");
    assert.equal((await call(`/api/sessions/${id}/box`, { itemId: "999" })).status, 400);
  } finally { server.close(); }
});

test("Save records every gift, the calendar day and Already has; a second Save after changes replaces the first", async () => {
  const claude = fakeClaude();
  const { db, server, call, id } = await serve({ client: claude });
  try {
    for (const itemId of ["11", "12", "15"]) await call(`/api/sessions/${id}/box`, { itemId });
    const before = claude.requests.length;
    const { body } = await call(`/api/sessions/${id}/box/save`, {});
    const s = body.session;
    assert.deepEqual(gifts(db, id).map(g => g.item_id), ["11", "12", "15"]);
    assert.equal(gifts(db, id)[0].chosen_at.slice(0, 10), new Date().toISOString().slice(0, 10), "the calendar marker is the day of Save");
    assert.deepEqual(owns(db, id), ["Item 11", "Item 12", "Item 15"]);
    assert.equal(s.choice.title, "Item 11, Item 12 and Item 15");
    assert.equal(s.box.saved, true);
    // The story's prepared card words are used, so no card message is asked for; an ordinary chat asks for one that fits all.
    await settle();
    const asked = claude.requests.slice(before).map(r => JSON.stringify(r.messages.at(-1)));
    assert.ok(asked.length <= 1);

    // Change gifts: one out, one in, Save again.
    await call(`/api/sessions/${id}/box/12`, null, "DELETE");
    let r = await call(`/api/sessions/${id}`);
    assert.equal(r.body.session.box.saved, false, "a changed box is not saved until Save");
    assert.deepEqual(gifts(db, id).map(g => g.item_id), ["11", "12", "15"], "the first record stays until then");
    await call(`/api/sessions/${id}/box`, { itemId: "16" });
    await settle();
    r = await call(`/api/sessions/${id}/box/save`, {});
    assert.deepEqual(gifts(db, id).map(g => g.item_id), ["11", "15", "16"], "the second Save replaces the first");
    assert.deepEqual(owns(db, id), ["Item 11", "Item 15", "Item 16"]);
    assert.equal(r.body.session.choice.title, "Item 11, Item 15 and Item 16");
    // More than three: "A, B and 2 more".
    await call(`/api/sessions/${id}/box`, { itemId: "12" });
    await settle();
    r = await call(`/api/sessions/${id}/box/save`, {});
    assert.equal(r.body.session.choice.title, "Item 11, Item 15 and 2 more");
    assert.equal((await call(`/api/sessions/${id}/box/save`, {})).status, 200);
  } finally { server.close(); }
});

test("an ordinary chat's Save asks for one card message that fits all the gifts", async () => {
  const claude = fakeClaude();
  const { db, server, call, id } = await serve({ client: claude });
  try {
    // Without the story's prepared words this is an ordinary chat.
    const brief = JSON.parse(db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json);
    delete brief._prepared; delete brief.story_id;
    db.prepare("UPDATE gift_sessions SET brief_json = ? WHERE id = ?").run(JSON.stringify(brief), id);
    await call(`/api/sessions/${id}/box`, { itemId: "11" });
    await call(`/api/sessions/${id}/box`, { itemId: "15" });
    const before = claude.requests.length;
    await call(`/api/sessions/${id}/box/save`, {});
    for (let i = 0; i < 50 && claude.requests.length === before; i++) await settle();
    const text = JSON.stringify(claude.requests.at(-1).messages.filter(m => m.role === "user").map(m => m.content));
    assert.match(text, /2 gifts together/);
    assert.match(text, /one message that fits the chosen gifts/);
  } finally { server.close(); }
});

test("Check out saves when needed, marks the chat, and then the box cannot change", async () => {
  const { db, server, call, id } = await serve();
  try {
    await call(`/api/sessions/${id}/box`, { itemId: "11" });
    await call(`/api/sessions/${id}/box`, { bundleIndex: 0 });
    const { status, body } = await call(`/api/sessions/${id}/checkout`, {});
    assert.equal(status, 200);
    assert.deepEqual(gifts(db, id).map(g => g.item_id), ["11", "13", "14"], "saved first");
    assert.ok(body.session.box.checkedOutAt);
    assert.ok(body.session.choice.checkedOutAt);
    assert.equal(body.session.box.note, "Demo checkout: no order is placed and nothing is charged.");
    for (const [url, b, method] of [[`/api/sessions/${id}/box`, { itemId: "12" }], [`/api/sessions/${id}/box/11`, null, "DELETE"], [`/api/sessions/${id}/box/save`, {}], [`/api/sessions/${id}/choose`, { itemId: "12" }]]) {
      const r = await call(url, b, method);
      assert.equal(r.status, 409, `${method ?? "POST"} ${url} is refused after check out`);
      assert.match(r.body.message, /^I'm sorry/);
    }
    assert.deepEqual(gifts(db, id).map(g => g.item_id), ["11", "13", "14"]);
    assert.equal((await call(`/api/sessions/${id}/checkout`, {})).status, 200, "checking out again changes nothing");
    // An empty box cannot be checked out.
    const other = await call("/api/sessions", { story: "david" });
    assert.equal((await call(`/api/sessions/${other.body.id}/checkout`, {})).status, 400);
  } finally { server.close(); }
});

test("the over-budget total is reported, not refused", async () => {
  const { db, server, call, id } = await serve();
  try {
    db.prepare("UPDATE session_products SET product_json = ? WHERE session_id = ? AND item_id = '11'").run(JSON.stringify(product(11, 500)), id);
    const r = await call(`/api/sessions/${id}/box`, { itemId: "11" });
    assert.equal(r.status, 200);
    assert.ok(r.body.box.total > r.body.box.budget, "over the budget, and still added");
    assert.equal((await call(`/api/sessions/${id}/box/save`, {})).status, 200);
  } finally { server.close(); }
});

test("the old Choose still works (fills the box and saves), a story still ends with its gift saved, and older chats show their choice in the box", async () => {
  const { db, server, call, id } = await serve();
  try {
    await call(`/api/sessions/${id}/box`, { itemId: "15" });
    // Maya's story ends by choosing its top single gift.
    const { body } = await call(`/api/sessions/${id}/choose`, { itemId: "11", scripted: true });
    assert.deepEqual(body.session.choice.itemIds, ["11"]);
    assert.deepEqual(body.session.box.items.map(i => i.itemId), ["11"], "the choice replaces the box");
    assert.equal(body.session.box.saved, true);
    assert.equal(body.session.box.checkedOutAt, null, "a story does not check out");
    assert.ok(body.session.greeting, "the story's prepared card is there");
    // A chat from before the box: a choice and no box.
    db.prepare("UPDATE gift_sessions SET box_json = NULL WHERE id = ?").run(id);
    const s = (await call(`/api/sessions/${id}`)).body.session;
    assert.deepEqual(s.box.items.map(i => i.itemId), ["11"]);
    assert.equal(s.box.saved, true);
  } finally { server.close(); }
});
