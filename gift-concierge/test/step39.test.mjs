// Step 39: the wider Trending standard. A measured keyword whose searches rose 10% or more counts with its own
// percentage; a top pick among Walmart's best sellers for the search that found it carries a flag that says exactly
// that (no Google claim); a story's picks may name such a best-seller entry. Fakes only.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { GROWTH_FLOOR, isEligibleTrend, loadResearch, trendFlagOf, withCategorySignals } from "../server/research.mjs";
import { createRunContext, pinBestSellers, runTool } from "../server/tools.mjs";
import { buildCuratedRun } from "../server/story-picks.mjs";
import { config } from "../server/config.mjs";
import { trendSentence, trendSource } from "../web/trend-text.js";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)), { trendSupplement: config.trendSupplementFile });
const table = withCategorySignals(research.trends, research.categorySignals);
const TODAY = "2026-12-10";
const P = (id, name, over = {}) => ({ id: String(id), name, brand: `Brand ${id}`, price: 30, rating: 4.6, reviews: 300, image: "/x.jpg", thumbnail: "/x.jpg",
  category: "Gaming", categoryPath: "Gaming", url: `https://www.walmart.com/ip/${id}`, seller: "Walmart.com", soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], ...over });

test("the growth floor: a steady-classed keyword up 10% or more is eligible with its own percentage; a flat one is not", () => {
  assert.equal(GROWTH_FLOOR, 10);
  const entry = topic => table.find(t => t.topic === topic);
  for (const [topic, pct] of [["body mist", 20], ["scrapbook kit", 17], ["Pokemon cards", 11]]) {
    assert.notEqual(entry(topic).direction, "rising", topic);
    assert.equal(isEligibleTrend(entry(topic)), true, topic);
    assert.deepEqual(trendFlagOf(entry(topic)), { topic, growthPct: pct, windowEnd: "2026-11-22" });
  }
  assert.equal(trendSentence(trendFlagOf(entry("body mist"))), 'US searches for "body mist" rose about 20% (to Nov 22, 2026).');
  for (const topic of ["retro sneakers", "utility jacket"]) assert.equal(isEligibleTrend(entry(topic)), false, topic);
  assert.equal(isEligibleTrend({ topic: "x", direction: "stable", growthPct: 9 }), false);
  assert.equal(isEligibleTrend({ topic: "x", direction: "stable", growthPct: null }), false, "no number is not a rise");
  // A category keyword keeps the category's sentence.
  assert.equal(trendFlagOf(entry("gaming mouse")).own, "stable");
});

test("the Walmart flag says only what Walmart's order shows", () => {
  const flag = { topic: "foot massager", growthPct: null, windowEnd: null, own: "walmart", walmartRank: 4, checkedOn: "2026-12-10" };
  assert.equal(trendSentence(flag), 'One of Walmart\'s best sellers for "foot massager" (checked Dec 10, 2026).');
  assert.equal(trendSource(flag), "Source: Walmart best-seller order, checked Dec 10, 2026.");
  assert.doesNotMatch(trendSentence(flag) + trendSource(flag), /Google|rose|%/);
  assert.equal(trendSentence({ ...flag, checkedOn: null }), 'One of Walmart\'s best sellers for "foot massager".');
});

function chat({ walmart }) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const brief = { relationship: "Parent", age: 58, gender: "Female", occasion: "Mother's Day", interests: ["Beauty & self-care/Skincare"], budget: 150, gift_type: "Individual gift", delivery_deadline: "Flexible", shopping_day: TODAY };
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify(brief)).lastInsertRowid);
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: table, session: { id, userId, recipientId: null, answers: brief, useCard: false }, limits: { walmartCallsPerRun: 50 } });
  return { db, ctx, id };
}
const pinsOf = (db, id) => db.prepare("SELECT item_id, topic, position, basis, growth_pct, window_end, checked_on FROM session_trends WHERE session_id = ? ORDER BY position").all(id).map(r => ({ ...r }));

test("a top pick among Walmart's 25 best sellers for the search that found it is pinned with basis walmart; so is any other shown product in that list", async () => {
  const massager = P(1, "Shiatsu Foot Massager with Heat", { price: 120 }), bath = P(2, "Heated Foot Bath", { price: 60 }), serum = P(3, "Night Serum Set", { price: 40 });
  const calls = [];
  const walmart = { configured: true, async search(q) { calls.push(q); return { products: q.sort === "bestseller" ? [P(90, "Other Massager"), bath, P(91, "Another"), massager] : [massager, bath] }; } };
  const { db, ctx, id } = chat({ walmart });
  await runTool(ctx, "search_products", { query: "foot massager", limit: 8 });
  assert.equal(ctx.foundBy.get("1"), "foot massager");
  const payload = { topPick: { product: massager }, alternatives: [{ product: bath }, { product: serum }], bundles: [] };
  assert.equal(await pinBestSellers(ctx, payload), 2);
  assert.deepEqual(calls.at(-1), { query: "foot massager", sort: "bestseller", limit: 25, maxPrice: 150 });
  assert.deepEqual(pinsOf(db, id), [
    { item_id: "2", topic: "foot massager", position: 2, basis: "walmart", growth_pct: null, window_end: null, checked_on: TODAY },
    { item_id: "1", topic: "foot massager", position: 4, basis: "walmart", growth_pct: null, window_end: null, checked_on: TODAY }]);
  // A top pick that already has a pin costs no call; one whose search is unknown costs none either.
  const before = calls.length;
  assert.equal(await pinBestSellers(ctx, payload), 0);
  assert.equal(await pinBestSellers(ctx, { topPick: { product: P(7, "Unknown thing") }, alternatives: [], bundles: [] }), 0);
  assert.equal(calls.length, before);
});

test("not among the best sellers, or a failed search: no pin, and nothing thrown", async () => {
  const thing = P(1, "Quiet Product");
  const none = chat({ walmart: { configured: true, async search(q) { return { products: q.sort === "bestseller" ? [P(90, "Other")] : [thing] }; } } });
  await runTool(none.ctx, "search_products", { query: "quiet", limit: 8 });
  assert.equal(await pinBestSellers(none.ctx, { topPick: { product: thing }, alternatives: [], bundles: [] }), 0);
  assert.deepEqual(pinsOf(none.db, none.id), []);
  let n = 0;
  const broken = chat({ walmart: { configured: true, async search() { if (n++) throw new Error("down"); return { products: [thing] }; } } });
  await runTool(broken.ctx, "search_products", { query: "quiet", limit: 8 });
  assert.equal(await pinBestSellers(broken.ctx, { topPick: { product: thing }, alternatives: [], bundles: [] }), 0);
});

test("a story's picks may name a best-seller entry: checked against Walmart's order, refused when the item is not in it", async () => {
  const maya = research.stories.find(s => s.id === "maya");
  const catalog = new Map([P(1001, "Wireless Gaming Controller", { price: 39.97 }), P(1002, "Mens Streetwear Hoodie"), P(1003, "Analog Wrist Watch for Men"), P(1004, "Cologne Gift Set for Men"), P(1005, "Gaming Chair Cushion"),
    ...Array.from({ length: 11 }, (_, i) => P(1006 + i, `Streetwear cap ${i}`, { price: 12, brand: `C${i}` }))].map(p => [p.id, p]));
  const picks = {
    top: { id: "1001", reason: "He games every night.", interest: "Gaming/Accessories" },
    alternatives: ["1002", "1003", "1004", "1005"].map(id => ({ id, reason: "A good pick for him." })),
    bundles: [["1006", "1007"], ["1008", "1009"], ["1010", "1011"], ["1012", "1013"], ["1014", "1015"]].map((ids, i) => ({ title: `Bundle ${i}`, reason: "Two things.", ids })),
    reserve: { singles: ["1016"], bundles: [] }, searches: [], sources: [{ query: "everything" }], greeting: "Happy birthday, {name}!",
    trending: [{ id: "1002", bestseller: "mens hoodie" }]
  };
  const asked = [];
  const walmart = { configured: true, async search(q) { asked.push(q); return { products: q.query === "mens hoodie" ? [P(77, "Other Hoodie"), P(78, "Third"), catalog.get("1002")] : q.query === "nothing of ours" ? [P(77, "Other Hoodie")] : [...catalog.values()] }; } };
  const ok = await buildCuratedRun({ story: maya, picks, walmart, questionnaire, trendTable: table, today: TODAY });
  assert.deepEqual(ok.failures, []);
  assert.deepEqual(asked.find(q => q.query === "mens hoodie"), { query: "mens hoodie", sort: "bestseller", limit: 25 }, "the plain words, best sellers first, no price limit");
  assert.deepEqual(ok.run.products.find(e => e.product.id === "1002").trending, { topic: "mens hoodie", growthPct: null, windowEnd: null, own: "walmart", walmartRank: 3, checkedOn: TODAY });
  const bad = await buildCuratedRun({ story: maya, picks: { ...picks, trending: [{ id: "1002", bestseller: "nothing of ours" }] }, walmart, questionnaire, trendTable: table, today: TODAY });
  assert.equal(bad.run, null);
  assert.ok(bad.failures.some(f => /Best seller "nothing of ours" for item 1002 .*not among Walmart's 1 best sellers/.test(f)), JSON.stringify(bad.failures));
});
