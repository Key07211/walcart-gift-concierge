import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { validateAnswers } from "../server/brief.mjs";
import { createRunContext, saveRecommendations, validatePresentation } from "../server/tools.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const limits = { agentTurns: 8, walmartCallsPerRun: 12, runSeconds: 45 };
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const wait = ms => new Promise(r => setTimeout(r, ms));

let nextId = 1000;
const product = (name, over = {}) => {
  const id = String(nextId++);
  return { id, name: `${name} ${id}`, brand: `Brand ${id}`, price: 10 + ((Number(id) * 7) % 13), wasPrice: null, rating: 4.4, reviews: 120,
    image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg", categoryPath: "Video Games/Accessories", category: "Accessories", categoryId: "1",
    url: `https://www.walmart.com/ip/${id}`, addToCartUrl: "", seller: null, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], description: "", ...over };
};
/** A Walmart stand-in that counts its calls; every query and page gives new items. */
function fakeWalmart() {
  const calls = [];
  return {
    configured: false, calls,
    async search({ query, start = 1 }) { calls.push({ query, start }); return { products: Array.from({ length: 4 }, () => product(`${query} page ${start}`)), cached: false }; },
    async lookup() { calls.push({ lookup: true }); return { products: [] }; }
  };
}
/** A Claude stand-in that records what it was sent and answers in one sentence. */
function fakeClient() {
  const sent = [];
  return { sent, messages: { async create(params) { sent.push(structuredClone(params.messages)); return { content: [{ type: "text", text: "Here you go." }], stop_reason: "end_turn", usage: {} }; } } };
}

async function serve({ walmart = fakeWalmart(), client = null, storyRuns } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart, client, momentum: {}, research, questionnaire, settings: config, ...(storyRuns ? { storyRuns } : {}) });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Riley" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const idle = async id => { for (let i = 0; i < 150; i++) { const { body } = await call(`/api/sessions/${id}`); if (!body.session.running) return body.session; await wait(20); } throw new Error("still running"); };
  return { db, server, call, idle, user, walmart, client };
}

/** A finished chat with a known first set: a top pick, four others, one bundle, and a reserve of four singles and one bundle. */
function seedChat(db, userId, walmart, { extraFound = 4 } = {}) {
  const { answers } = validateAnswers(questionnaire, { relationship: "Friend", age: 30, occasion: "Birthday", interests: ["Gaming/Accessories"],
    budget: 100, gift_type: "Either", delivery_zip: "94704", delivery_deadline: inDays(30), exclusions: "headset" });
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify(answers)).lastInsertRowid);
  const session = { id, userId, recipientId: null, answers, useCard: true, freshMode: false };
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: [], session, limits });
  const p = Array.from({ length: 16 + extraFound }, (_, i) => product(`Gaming item ${i}`));
  ctx.remember(p, true);
  const input = {
    top_pick: { item_id: p[0].id, headline: "For game nights", reason: "He games every weekend and this fits the budget well." },
    alternatives: p.slice(1, 5).map(x => ({ item_id: x.id, reason: "A good gaming pick.", matched_interest: "Accessories" })),
    bundles: [{ title: "Game night", item_ids: p.slice(5, 8).map(x => x.id), reason: "Three things for game night." }],
    reserve_singles: p.slice(8, 12).map(x => ({ item_id: x.id, reason: "Kept back for later.", matched_interest: "Accessories" })),
    reserve_bundles: [{ title: "Reserve set", item_ids: p.slice(12, 15).map(x => x.id), reason: "Another set." }]
  };
  const { payload } = validatePresentation(ctx, input);
  saveRecommendations(ctx, payload, null);
  return { id, p, ctx };
}

test("the reserve is checked like the main set, and a bad reserve item is dropped without touching the main set", () => {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const { ctx, p } = seedChat(db, userId, fakeWalmart());
  const pricey = product("Gaming deluxe", { price: 150 }), excluded = product("Gaming Headset Pro"), late = product("Gaming import", { soldByWalmart: false, inStores: false, preOrder: true });
  ctx.remember([pricey, excluded, late], true);
  const input = {
    top_pick: { item_id: p[0].id, headline: "For game nights", reason: "He games every weekend and this fits the budget well." },
    alternatives: p.slice(1, 5).map(x => ({ item_id: x.id, reason: "A good gaming pick." })),
    bundles: [{ title: "Game night", item_ids: p.slice(5, 8).map(x => x.id), reason: "Three things." }],
    reserve_singles: [{ item_id: pricey.id, reason: "Too dear." }, { item_id: excluded.id, reason: "To avoid." }, { item_id: p[1].id, reason: "Already shown." },
      { item_id: "999999", reason: "Made up." }, { item_id: p[9].id, reason: "Fine." }, { item_id: p[9].id, reason: "Twice." }],
    reserve_bundles: [{ title: "Too dear", item_ids: [pricey.id, p[10].id], reason: "x" }, { title: "Reuses the top", item_ids: [p[0].id, p[11].id], reason: "x" },
      { title: "Good", item_ids: [p[12].id, p[13].id], reason: "Fine." }]
  };
  const { errors, payload, reserveDropped } = validatePresentation(ctx, input);
  assert.deepEqual(errors, [], "the main set is untouched by bad reserve items");
  assert.equal(payload.alternatives.length, 4);
  assert.deepEqual(payload.reserve.singles.map(r => r.product.id), [p[9].id]);
  assert.deepEqual(payload.reserve.bundles.map(b => b.title), ["Good"]);
  assert.ok(reserveDropped.length >= 6);
  assert.ok(payload.shown.includes(p[0].id) && payload.shown.includes(p[7].id), "the set records what it shows");
});

test("Refresh is immediate and in place: reserve first, then products already found, then the next page, then nothing", async () => {
  const { db, server, call, user, walmart } = await serve();
  try {
    const { id, p } = seedChat(db, user.id, walmart);
    const rows = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(id).n;
    const versions = () => db.prepare("SELECT COUNT(*) AS n FROM recommendations WHERE session_id = ?").get(id).n;
    const before = { rows: rows(), versions: versions(), calls: walmart.calls.length };

    const first = await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.equal(first.status, 200, "answered at once, not as a background turn");
    assert.equal(first.body.refreshed, true);
    const rec1 = first.body.recommendations;
    assert.equal(rec1.topPick.product.id, p[0].id, "the top pick stays");
    assert.deepEqual(rec1.alternatives.map(a => a.product.id), p.slice(8, 12).map(x => x.id), "the reserve comes first");
    assert.deepEqual(rec1.bundles.map(b => b.title), ["Game night"], "the other side stays");
    assert.equal(rec1.version, 1);
    assert.equal(rec1.reserve, undefined, "the reserve stays on the server");
    assert.equal(versions(), before.versions, "no new version");
    assert.equal(rows(), before.rows, "no chat rows");
    assert.equal(walmart.calls.length, before.calls, "no Walmart call");

    const second = (await call(`/api/sessions/${id}/refresh`, { side: "single" })).body.recommendations;
    const foundIds = p.slice(15).map(x => x.id);
    assert.equal(second.alternatives.length, 4);
    assert.ok(second.alternatives.every(a => foundIds.includes(a.product.id)), "then products the chat already found");
    assert.equal(walmart.calls.length, before.calls);

    const third = (await call(`/api/sessions/${id}/refresh`, { side: "single" })).body.recommendations;
    assert.ok(walmart.calls.some(c => c.start > 1), "then the next page of the search");
    const shownSoFar = new Set([...p.slice(0, 15).map(x => x.id), ...second.alternatives.map(a => a.product.id)]);
    assert.ok(third.alternatives.length >= 3 && third.alternatives.every(a => !shownSoFar.has(a.product.id)));

    const bundles = (await call(`/api/sessions/${id}/refresh`, { side: "bundle" })).body.recommendations;
    assert.equal(bundles.bundles[0].title, "Game night", "the top bundle stays");
    assert.equal(bundles.bundles[1].title, "Reserve set", "the reserve bundle comes first");
    assert.deepEqual(bundles.alternatives, third.alternatives, "single gifts stay");

    walmart.search = async () => ({ products: [], cached: false });
    db.prepare("DELETE FROM session_products WHERE session_id = ?").run(id);
    const stored = db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(id).payload_json;
    const none = await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.equal(none.body.refreshed, false, "nothing new: the page says so");
    assert.equal(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(id).payload_json, stored, "and nothing changes");
    assert.equal(versions(), 1);
    assert.equal(rows(), before.rows);
  } finally { server.close(); }
});

test("after a Refresh the agent's next turn starts with what the page now shows, once", async () => {
  const client = fakeClient();
  const { db, server, call, idle, user, walmart } = await serve({ client });
  try {
    const { id, p } = seedChat(db, user.id, walmart);
    await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.equal((await call(`/api/sessions/${id}/messages`, { text: "Something a bit cheaper" })).status, 202);
    await idle(id);
    const turn = client.sent.at(-1).at(-1).content;
    assert.ok(turn.startsWith("[page state]"));
    assert.ok(turn.includes(p[8].id) && turn.includes("Something a bit cheaper"));
    await call(`/api/sessions/${id}/messages`, { text: "Thanks" });
    await idle(id);
    assert.equal(client.sent.at(-1).at(-1).content, "Thanks", "the note is sent once");
  } finally { server.close(); }
});

test("Refresh says busy while a run is going", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const walmart = fakeWalmart(), search = walmart.search;
  walmart.search = async args => { await gate; return search(args); };
  const { server, call, idle } = await serve({ walmart });
  try {
    // Without prepared data a story searches at once; the search waits on the gate, so the run is still going.
    const { body: { id } } = await call("/api/sessions", { story: "maya" });
    assert.equal((await call(`/api/sessions/${id}/refresh`, { side: "single" })).status, 409);
    release();
    await idle(id);
    assert.equal((await call(`/api/sessions/${id}/refresh`, { side: "sideways" })).status, 400);
  } finally { server.close(); }
});

test("a prepared story opens ready, with no Claude or Walmart call; without its data the story runs live", async () => {
  const p = Array.from({ length: 12 }, (_, i) => product(`Prepared item ${i}`));
  const run = {
    recordedAt: "2026-12-06T10:00:00.000Z", model: "test", greeting: "Happy birthday, {name}! Game on.",
    progress: [{ type: "search", query: "gaming accessories", maxPrice: 50 }, { type: "found", query: "gaming accessories", count: 8, thumbnails: [] }],
    products: p.map((x, i) => ({ product: x, detailed: i === 0 })),
    payload: { topPick: { product: p[0], headline: "For game nights", reason: "A long enough reason for the top pick.", matchedInterests: [] },
      alternatives: p.slice(1, 4).map(x => ({ product: x, reason: "Good.", matchedInterest: null })),
      bundles: [{ title: "Set", reason: "Fine.", items: p.slice(4, 6), total: p[4].price + p[5].price }],
      reserve: { singles: p.slice(6, 10).map(x => ({ product: x, reason: "Later.", matchedInterest: null })), bundles: [] },
      shown: p.slice(0, 6).map(x => x.id), source: "agent", open: null, followUp: null, delivery: { text: "On time." } }
  };
  const walmart = fakeWalmart(), client = fakeClient();
  const { db, server, call } = await serve({ walmart, client, storyRuns: () => ({ maya: run }) });
  try {
    assert.equal((await call("/api/stories/maya/script")).body.prepared, true);
    const created = await call("/api/sessions", { story: "maya" });
    assert.equal(created.status, 201);
    assert.equal(created.body.prepared, true);
    assert.equal(created.body.replay.length, 2);
    const { session } = (await call(`/api/sessions/${created.body.id}`)).body;
    assert.equal(session.status, "ready");
    assert.equal(session.running, false);
    assert.equal(session.recommendations.version, 1);
    assert.equal(session.recommendations.topPick.product.id, p[0].id);
    assert.equal(session.recommendations.prepared.recordedAt, run.recordedAt);
    assert.equal(session.thread.filter(m => m.ui?.kind === "ask").length, 4, "the questionnaire it acted out");
    assert.ok(session.thread.some(m => m.role === "user" && m.text === "Partner · Jordan · Birthday"));
    assert.ok(session.thread.some(m => m.ui?.kind === "results"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_products WHERE session_id = ?").get(session.id).n, 12);
    const context = db.prepare("SELECT role, content_json FROM messages WHERE session_id = ? AND phase = 'main' ORDER BY id").all(session.id);
    assert.deepEqual(context.map(m => m.role), ["user", "assistant"]);
    assert.ok(JSON.parse(context[0].content_json).includes("<brief>"));
    assert.ok(JSON.parse(context[1].content_json).includes(`item ${p[0].id}`));
    assert.equal(walmart.calls.length, 0, "no Walmart call");
    assert.equal(client.sent.length, 0, "no Claude call");
    // Refresh works from the recorded reserve, and choosing a gift starts the card with the prepared words.
    const fresh = await call(`/api/sessions/${session.id}/refresh`, { side: "single" });
    assert.deepEqual(fresh.body.recommendations.alternatives.map(a => a.product.id), p.slice(6, 9).map(x => x.id));
    const chosen = await call(`/api/sessions/${session.id}/choose`, { itemId: p[0].id });
    assert.equal(chosen.body.session.greeting.text, run.greeting);
  } finally { server.close(); }

  const live = await serve({ walmart: fakeWalmart(), storyRuns: () => ({}) });
  try {
    const created = await live.call("/api/sessions", { story: "maya" });
    assert.equal(created.body.prepared, undefined);
    const session = await live.idle(created.body.id);
    assert.ok(live.walmart.calls.length > 0, "without data it searches live");
    assert.equal(session.recommendations.prepared, undefined);
  } finally { live.server.close(); }
});
