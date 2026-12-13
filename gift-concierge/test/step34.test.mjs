// Step 34: the same rules for live chats. Gift rules (season, age, accessory, thin reviews), the filter, the budget's
// upper band, bundles that use the budget, Trending from a chat's rising-keyword searches, the loosened title match, the
// horizon setting, and product details that keep the search's data. Fakes only: no Claude, no Walmart.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { ageMismatch, genderMismatch, notAGiftAlone, seasonMismatch, thinReviews, whyNot } from "../server/gift-rules.mjs";
import { buildCuratedRun } from "../server/story-picks.mjs";
import { rescueSelection } from "../server/rescue.mjs";
import { createRunContext, runTool, risingSearches, tallySearch, trendSearch, usable, validatePresentation } from "../server/tools.mjs";
import { composeBundles, preSearch, spread } from "../server/agent.mjs";
import { trendIsCurrent } from "../server/research.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const TODAY = "2026-12-09";
const P = (id, name, over = {}) => ({ id: String(id), name, brand: `Brand ${id}`, price: 20, rating: 4.5, reviews: 200, image: "/x.jpg", thumbnail: "/x.jpg",
  category: "Gifts", categoryPath: "Gifts", url: `https://www.walmart.com/ip/${id}`, seller: "Walmart.com", soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], ...over });

test("the gift rules: season, age, not a gift alone, thin reviews, and whyNot's order", () => {
  assert.equal(seasonMismatch(P(1, "Festive Bath Gift Set"), "Mother's Day"), "Festive");
  assert.equal(seasonMismatch(P(1, "Santa Hat"), "Birthday"), "Santa");
  assert.equal(seasonMismatch(P(1, "Holiday Cookie Kit"), "Christmas"), null, "Christmas is the season");
  assert.equal(seasonMismatch(P(1, "Merrell Hiking Boots"), "Birthday"), null, "whole words only");
  assert.deepEqual(ageMismatch(P(1, "Dinosaur Book, Ages 3-5"), 8), { min: 3, max: 5 });
  assert.equal(ageMismatch(P(1, "Craft Kit, Ages 6+"), 8), null);
  assert.equal(ageMismatch(P(1, "Craft Kit, Ages 6+"), null), null, "an unknown age is never a mismatch");
  assert.equal(ageMismatch(P(1, "Dinosaur Book, Ages 3-5"), undefined), null);
  assert.ok(ageMismatch(P(1, "Teen Makeup Kit, Ages 13+"), 8));
  assert.equal(notAGiftAlone(P(1, "Replacement Watch Band 22mm")), true);
  assert.equal(notAGiftAlone(P(1, "Silicone Watch Strap")), true);
  assert.equal(notAGiftAlone(P(1, "Beard Oil Refill")), true);
  assert.equal(notAGiftAlone(P(1, "Replacement Parts Kit for Blender")), true);
  assert.equal(notAGiftAlone(P(1, "Men's Analog Watch")), false);
  assert.equal(thinReviews(P(1, "x", { reviews: 9 })), true);
  assert.equal(thinReviews(P(1, "x", { reviews: 10 })), false);
  assert.equal(thinReviews(P(1, "x", { rating: 5, reviews: undefined })), true, "a rating with no count is thin");
  assert.equal(whyNot(P(1, "Festive Kids Book, Ages 3-5, Refill"), { occasion: "Birthday", age: 30 }), "season");
  assert.equal(whyNot(P(1, "Kids Book, Ages 3-5, Refill"), { occasion: "Birthday", age: 30 }), "age");
  assert.equal(whyNot(P(1, "Kids Book Refill"), { occasion: "Birthday", age: 30 }), "accessory");
  assert.equal(whyNot(P(1, "Leather Journal"), { occasion: "Birthday", age: 30 }), null);
});

/** A chat (live unless story is given) with a run context over a fake Walmart. */
function chat({ answers = {}, story = null, walmart = {}, trendTable = [] } = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const brief = { relationship: "Parent", age: 58, occasion: "Mother's Day", interests: ["Beauty & self-care/Skincare"], budget: 150, gift_type: "Individual gift",
    delivery_deadline: "Flexible", shopping_day: TODAY, ...answers, ...(story ? { story_id: story } : {}) };
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify(brief)).lastInsertRowid);
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable, session: { id, userId, recipientId: null, answers: brief, useCard: false }, limits: { walmartCallsPerRun: 50 } });
  return { db, ctx, id, userId };
}

test("the filter hides the rules' products, counts them, names them in the blockers; a story chat is not filtered", () => {
  const list = [P(1, "Festive Spa Gift Set"), P(2, "Rose Face Serum"), P(3, "Bath Bombs, Ages 3-5"), P(4, "Replacement Brush Heads"), P(5, "Lavender Lotion")];
  const live = chat();
  const r = usable(live.ctx, list);
  assert.deepEqual(r.kept.map(p => p.id), ["2", "5"]);
  assert.equal(r.hidden, 3); assert.equal(r.ruled, 3);
  const s = tallySearch(live.ctx, { products: list });
  assert.equal(s.hidden, 3);
  assert.deepEqual(s.blockers, { season: 1, age: 1, accessory: 1 });
  live.ctx.remember(list);
  const v = validatePresentation(live.ctx, { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for this." }, alternatives: [] });
  assert.ok(v.errors.some(e => /Christmas-season item/.test(e)), "a presented item is checked as well");
  // A story chat keeps everything (a curated run is checked already; a recorded one must not lose items).
  const story = chat({ story: "david" });
  assert.equal(usable(story.ctx, list).kept.length, 5);
  assert.deepEqual(tallySearch(story.ctx, { products: list }).blockers, {});
});

/** A Walmart stand-in that records every call and answers each search with products made for it. */
function fakeWalmart({ delay = 0, results = null } = {}) {
  const calls = [];
  const wait = () => new Promise(r => setTimeout(r, delay));
  let n = 100;
  return {
    calls, configured: true,
    async search(args) { calls.push({ kind: "search", ...args }); await wait(); return { products: results?.(args) ?? Array.from({ length: 4 }, () => P(n++, `${args.query} item ${n}`, { price: Math.min(args.maxPrice ?? 50, 30 + (n % 5) * 10) })) }; },
    async lookup(ids) { calls.push({ kind: "lookup", ids }); await wait(); return { products: [] }; },
    async reviews(id) { calls.push({ kind: "reviews", id }); await wait(); return { average: 4.5, total: 100, reviews: [] }; }
  };
}

test("the upper band: with $60 or more, one more search for each of the first three interests, at once; none under $60", async () => {
  const walmart = fakeWalmart();
  const answers = { budget: 150, interests: ["Beauty & self-care/Skincare", "Beauty & self-care/Fragrances", "Home & decor/Candles", "Books & stationery/Journals"] };
  const { ctx } = chat({ answers, walmart });
  const block = await preSearch(ctx);
  const searches = walmart.calls.filter(c => c.kind === "search");
  const upper = searches.filter(c => c.minPrice === 60);
  assert.equal(searches.length - upper.length, 4, "the first searches as before");
  assert.equal(upper.length, 3, "the first three interests");
  assert.ok(upper.every(c => c.maxPrice === 150 && c.sort === "bestseller" && c.limit === 10));
  assert.match(block, /band="upper half of the budget"/);
  const cheap = fakeWalmart();
  await preSearch(chat({ answers: { ...answers, budget: 50 }, walmart: cheap }).ctx);
  assert.ok(!cheap.calls.some(c => c.kind === "search" && c.minPrice > 12.5), "no upper band under $60");
});

test("rule-made bundles reach for half the budget, and thin reviews come last", () => {
  const answers = { gift_type: "Either", interests: ["Beauty & self-care/Skincare"] };
  const cheap = [1, 2, 3, 4].map(i => P(10 + i, `Cheap thing ${i}`, { price: 5, rating: 5, reviews: 5000, brand: `C${i}` }));
  const fuller = [1, 2, 3].map(i => P(20 + i, `Fuller thing ${i}`, { price: 20, rating: 4.1, reviews: 150, brand: `F${i}` }));
  const one = composeBundles({ candidates: [...cheap, ...fuller], count: 1, answers, budget: 100, used: new Set(), labelFor: () => "Skincare", interests: ["Skincare"] });
  assert.ok(one[0].total >= 50, `the bundle comes near half the budget: $${one[0].total}`);
  // Nothing can reach it: the bundle is still made.
  const low = composeBundles({ candidates: cheap, count: 1, answers, budget: 100, used: new Set(), labelFor: () => "Skincare", interests: ["Skincare"] });
  assert.equal(low[0].items.length, 3);
  // Thin reviews: a better-rated item with 4 reviews waits behind ones with enough.
  const thin = P(31, "Thin but lovely", { rating: 5, reviews: 4, price: 20, brand: "T" });
  const made = composeBundles({ candidates: [thin, ...fuller], count: 1, answers, budget: 100, used: new Set(), labelFor: () => "Skincare", interests: ["Skincare"] });
  assert.ok(!made[0].items.includes(thin));
  const only = composeBundles({ candidates: [thin, fuller[0]], count: 1, answers, budget: 100, used: new Set(), labelFor: () => "Skincare", interests: ["Skincare"] });
  assert.ok(only[0].items.includes(thin), "used when nothing else fits its slot");
  // The singles' order (reserve, Refresh, offline picks): thin last.
  const order = spread([{ label: "Skincare", items: [thin, fuller[0]] }]).map(e => e.item.id);
  assert.deepEqual(order, ["21", "31"]);
});

const TRENDS = [
  { topic: "skincare gift set", direction: "rising", score: 70, growthPct: 55, window_end: "2026-11-22", interests: ["Beauty & self-care"] },
  { topic: "face serum", direction: "rising", score: 62, growthPct: 30, window_end: "2026-11-22", interests: ["Beauty & self-care"] },
  { topic: "lip oil", direction: "rising", score: 58, growthPct: 20, window_end: "2026-11-22", interests: ["Beauty & self-care"] },
  { topic: "bath bombs", direction: "stable", score: 80, growthPct: 2, window_end: "2026-11-22", interests: ["Beauty & self-care"] },
  { topic: "old skincare fad", direction: "rising", score: 90, growthPct: 80, window_end: "2026-06-01", interests: ["Beauty & self-care"] },
  { topic: "gaming chair", direction: "rising", score: 99, growthPct: 90, window_end: "2026-11-22", interests: ["Gaming"] },
  { topic: "crossbody bag", direction: "rising", score: 60, growthPct: 40, window_end: "2026-11-22", interests: ["Fashion & accessories"] },
  { topic: "bag charm", direction: "rising", score: 50, growthPct: 33, window_end: "2026-11-22", interests: ["Fashion & accessories"] }
];

test("trend searches: rising, current, fitting keywords, best first, at most three (two before step 35); the keyword and place kept beside the products", async () => {
  const walmart = fakeWalmart({ results: args => args.query === "skincare gift set" ? [P(501, "Glow Kit"), P(502, "Festive Glow Kit"), P(503, "Spa Kit")] : null });
  const { db, ctx, id } = chat({ walmart, trendTable: TRENDS });
  // Step 35 raised the limit from two to three.
  assert.deepEqual(risingSearches(ctx).map(t => t.topic), ["skincare gift set", "face serum", "lip oil"]);
  const out = await trendSearch(ctx, TRENDS[0]);
  assert.deepEqual(walmart.calls[0], { kind: "search", query: "skincare gift set", sort: "bestseller", limit: 25, maxPrice: 150 });
  assert.deepEqual(out.products.map(p => p.id), ["501", "503"], "the same filter as any search");
  assert.ok(!JSON.stringify(out).match(/position|walmartRank|trending/), "the model sees no place and no flag");
  assert.deepEqual(db.prepare("SELECT item_id, topic, position, growth_pct, window_end, checked_on FROM session_trends WHERE session_id = ? ORDER BY item_id").all(id).map(r => ({ ...r })),
    [{ item_id: "501", topic: "skincare gift set", position: 1, growth_pct: 55, window_end: "2026-11-22", checked_on: TODAY },
     { item_id: "503", topic: "skincare gift set", position: 3, growth_pct: 55, window_end: "2026-11-22", checked_on: TODAY }]);
  assert.ok(!JSON.stringify(ctx.products.get("501")).includes("skincare gift set"), "never inside the product");
  // In the pre-search: two keyword searches, 25 results each, at once with the others.
  const w2 = fakeWalmart();
  const block = await preSearch(chat({ walmart: w2, trendTable: TRENDS }).ctx);
  assert.deepEqual(w2.calls.filter(c => c.limit === 25).map(c => c.query), ["skincare gift set", "face serum", "lip oil"]);
  assert.match(block, /Rising searches: .*A trend is a lead, not proof/);
  assert.match(block, /<rising_search keyword="skincare gift set">/);
});

async function serve(trendTable) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, trendTable, research, questionnaire, settings: { ...config, today: TODAY }, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Trend Tester" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async url => (await fetch(base + url, { headers: { cookie } })).json();
  /** A live chat showing these products (top pick first), with pins for some of them. */
  const liveChat = (products, pins = [], brief = {}) => {
    const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(user.id, JSON.stringify({ relationship: "Friend", occasion: "Birthday", budget: 150, gift_type: "Either", shopping_day: TODAY, ...brief })).lastInsertRowid);
    for (const p of products) db.prepare("INSERT INTO session_products (session_id, item_id, product_json) VALUES (?, ?, ?)").run(id, p.id, JSON.stringify(p));
    for (const [itemId, topic, position] of pins) db.prepare("INSERT INTO session_trends (session_id, item_id, topic, position, growth_pct, window_end, checked_on) VALUES (?, ?, ?, ?, 55, '2026-11-22', ?)").run(id, itemId, topic, position, TODAY);
    const payload = { topPick: { product: products[0], headline: "Top", reason: "A long enough reason." }, alternatives: products.slice(1, -2).map(p => ({ product: p, reason: "Good." })),
      bundles: [{ title: "Set", reason: "Fine.", items: products.slice(-2), total: 40 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" };
    db.prepare("INSERT INTO recommendations (session_id, version, payload_json) VALUES (?, 1, ?)").run(id, JSON.stringify(payload));
    return id;
  };
  return { db, server, call, liveChat };
}
const flagsOf = rec => Object.fromEntries([rec.topPick.product, ...rec.alternatives.map(a => a.product), ...rec.bundles.flatMap(b => b.items)].map(p => [p.id, p.trending]));

test("the flag in a live chat: the chat's trend search wins, with the Walmart half; the old rule still works; story chats as before", async () => {
  const { server, call, liveChat } = await serve(TRENDS);
  try {
    const products = [P(501, "Glow Kit"), P(502, "Skincare Gift Set for Women"), P(503, "Plain Mug"), P(504, "Rose Face Serum Duo"), P(505, "Skincare Gift Set Deluxe")];
    const id = liveChat(products, [["501", "skincare gift set", 1], ["505", "skincare gift set", 4]]);
    const f = flagsOf((await call(`/api/sessions/${id}`)).session.recommendations);
    assert.deepEqual(f["501"], { topic: "skincare gift set", growthPct: 55, windowEnd: "2026-11-22", walmartRank: 1, checkedOn: TODAY }, "pinned: the title alone would not flag it");
    assert.deepEqual(f["502"], { topic: "skincare gift set", growthPct: 55, windowEnd: "2026-11-22" }, "today's rule, by its title");
    assert.equal(f["503"], null);
    assert.deepEqual(f["504"], { topic: "face serum", growthPct: 30, windowEnd: "2026-11-22" }, "the rule, in a bundle");
    assert.equal(f["505"].walmartRank, 4, "both hold: the pin wins, in a bundle too");
    const details = await call(`/api/sessions/${id}/items/501`);
    assert.equal(details.product.trending.walmartRank, 1);
    // Another chat does not see this chat's pins.
    const other = liveChat(products);
    assert.equal(flagsOf((await call(`/api/sessions/${other}`)).session.recommendations)["501"], null);
  } finally { server.close(); }
});

test("the title match, loosened: the keyword's words in order with at most two others between", async () => {
  const { server, call, liveChat } = await serve(TRENDS);
  try {
    const products = [P(601, "Crossbody Sling Bag, Black"), P(602, "Backpacks Charm Keychain"), P(603, "Crossbody Mini Leather Sling Bag"), P(604, "Bag Charm"), P(605, "Charm for Bag")];
    const f = flagsOf((await call(`/api/sessions/${liveChat(products)}`)).session.recommendations);
    assert.equal(f["601"]?.topic, "crossbody bag", "one word between");
    assert.equal(f["602"], null, "\"Backpacks\" is not \"bag\"");
    assert.equal(f["603"], null, "three words between: too far");
    assert.equal(f["604"]?.topic, "bag charm");
    assert.equal(f["605"], null, "not in order");
  } finally { server.close(); }
});

test("the horizon is the TREND_HORIZON_DAYS setting, default 28", () => {
  const before = process.env.TREND_HORIZON_DAYS;
  try {
    delete process.env.TREND_HORIZON_DAYS;
    assert.equal(config.trendHorizonDays, 28);
    assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2026-12-20"), true);
    assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2026-12-21"), false);
    process.env.TREND_HORIZON_DAYS = "60";
    assert.equal(config.trendHorizonDays, 60);
    assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2027-01-21"), true);
    assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2027-01-22"), false);
    process.env.TREND_HORIZON_DAYS = "nonsense";
    assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2026-12-21"), false, "a bad value is the default");
  } finally { if (before == null) delete process.env.TREND_HORIZON_DAYS; else process.env.TREND_HORIZON_DAYS = before; }
});

test("details keep the search's data for a product the chat holds; a product it does not hold is marked as from the lookup", async () => {
  const held = P(701, "Rose Serum", { price: 9.97, seller: "Walmart.com", soldByWalmart: true, description: "Short." });
  const walmart = { configured: true, calls: [],
    async lookup(ids) { this.calls.push(ids); return { products: [
      { ...held, name: "Rose Serum (lookup name)", price: 32.83, seller: "Marketplace Co", soldByWalmart: false, inStores: false, description: "A much longer description from the item page.", brand: "Rosa" },
      P(703, "Not held", { price: 25, seller: "Other Seller", soldByWalmart: false })] }; } };
  const { ctx } = chat({ walmart });
  ctx.remember([held, P(702, "Lip Balm Trio", { price: 12 })]);
  const out = JSON.parse((await runTool(ctx, "get_product_details", { item_ids: ["701", "702", "703"] })).content);
  const byId = Object.fromEntries(out.products.map(p => [p.id, p]));
  assert.deepEqual([byId["701"].name, byId["701"].price, byId["701"].sold_by], ["Rose Serum", 9.97, "Walmart"], "name, price and seller stay the search's");
  assert.equal(byId["701"].description, "A much longer description from the item page.", "the lookup adds only what search does not carry");
  assert.equal(byId["701"].source, undefined);
  assert.equal(ctx.products.get("701").price, 9.97);
  assert.equal(ctx.products.get("701").inStores, true, "stock and delivery signals stay");
  assert.ok(byId["702"], "the lookup said not available: a product search returned is not removed");
  assert.ok(!ctx.unavailable?.has("702"));
  assert.equal(byId["703"].source, "item lookup; price and seller may differ from search results");
  assert.equal(byId["703"].price, 25);
  // A product neither held nor returned is unavailable, as before.
  await runTool(ctx, "get_product_details", { item_ids: ["704"] });
  assert.ok(ctx.unavailable.has("704"));
});

// ---------------------------------------------------------------- round 2 (R1 to R6), after three real chats

test("R1: a rising keyword fits the interest as chosen: the same path, or one the parent of the other", () => {
  const table = [
    { topic: "perfume gift set", direction: "rising", score: 67, growthPct: 125, window_end: "2026-11-22", interests: ["Beauty & self-care/Fragrances"] },
    { topic: "skincare fridge", direction: "rising", score: 50, growthPct: 20, window_end: "2026-11-22", interests: ["Beauty & self-care/Skincare"] },
    { topic: "bag charm", direction: "rising", score: 50, growthPct: 33, window_end: "2026-11-22", interests: ["Fashion & accessories"] },
    { topic: "crossbody bag", direction: "rising", score: 60, growthPct: 40, window_end: "2026-11-22", interests: ["Fashion & accessories/Bags"] }
  ];
  const topics = interests => risingSearches(chat({ answers: { interests }, trendTable: table }).ctx).map(t => t.topic);
  assert.deepEqual(topics(["Beauty & self-care/Skincare"]), ["skincare fridge"], "Fragrances is not Skincare, though both are Beauty");
  assert.deepEqual(topics(["Beauty & self-care"]), ["perfume gift set", "skincare fridge"], "the group fits its children");
  assert.deepEqual(topics(["Fashion & accessories/Bags"]), ["crossbody bag", "bag charm"], "a keyword tagged with the group fits the child");
  assert.deepEqual(topics(["Gaming/Accessories"]), []);
});

test("R2: made for the other gender, with word edges (\"Women's\" is not \"men's\"); a warning in the story builder", async () => {
  const n = name => ({ name });
  assert.equal(genderMismatch(n("Dove Men+Care Gift Set For Men"), "Female"), "Men+Care");
  assert.equal(genderMismatch(n("Men's Leather Wallet"), "Female"), "Men's");
  assert.equal(genderMismatch(n("Mens Hoodie"), "Female"), "Mens");
  assert.equal(genderMismatch(n("Gift Set for Him"), "Female"), "for Him");
  assert.equal(genderMismatch(n("Boys' Graphic Tee"), "Female"), "Boys'");
  assert.equal(genderMismatch(n("Women's Slippers"), "Female"), null, "Women's contains men's: not a match");
  assert.equal(genderMismatch(n("Womens Robe"), "Female"), null);
  assert.equal(genderMismatch(n("Watch for Men and Women"), "Female"), null, "names both");
  assert.equal(genderMismatch(n("Unisex Mens Hoodie"), "Female"), null, "unisex");
  assert.equal(genderMismatch(n("Ladies Watch"), "Male"), "Ladies");
  assert.equal(genderMismatch(n("Women's Watch"), "Male"), "Women's");
  assert.equal(genderMismatch(n("Girls' Tee"), "Male"), "Girls'");
  assert.equal(genderMismatch(n("Perfume for Her"), "Male"), "for Her");
  assert.equal(genderMismatch(n("Men's Watch"), "Male"), null);
  assert.equal(genderMismatch(n("Men's Watch"), "Prefer not to specify"), null, "any other gender: never");
  assert.equal(genderMismatch(n("Men's Watch"), undefined), null);
  assert.equal(whyNot(n("Dove Men+Care Gift Set For Men"), { occasion: "Mother's Day", age: 58, gender: "Female" }), "gender");
  // The filter, the tallies and the notes in a live chat for a mother.
  const live = chat({ answers: { gender: "Female" } });
  const list = [P(1, "Dove Men+Care Gift Set For Men"), P(2, "Rose Body Lotion")];
  assert.deepEqual(usable(live.ctx, list).kept.map(p => p.id), ["2"]);
  assert.deepEqual(tallySearch(live.ctx, { products: list }).blockers, { gender: 1 });
  live.ctx.remember(list);
  assert.ok(validatePresentation(live.ctx, { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for this." } }).errors
    .some(e => e.includes("is made for men, and this gift is for a woman.")));
  // In the story builder: a warning, not a stop (Michael's niece is "Female").
  const michael = research.stories.find(s => s.id === "michael");
  const catalog = new Map(Array.from({ length: 16 }, (_, i) => [String(2001 + i), P(2001 + i, i === 2 ? "Boys' Craft Kit" : `Rainbow craft item ${i}`, { price: i ? 10 : 45 })]));
  const picks = { top: { id: "2001", reason: "Unicorns and art.", interest: "Arts & crafts" }, alternatives: [], greeting: "Merry Christmas, {name}!", searches: [], sources: [{ query: "all" }],
    bundles: [0, 1, 2].map(b => ({ title: `Box ${b}`, reason: "Crafts.", ids: Array.from({ length: 5 }, (_, i) => String(2002 + b * 5 + i)) })), reserve: { singles: [], bundles: [] }, trending: [] };
  const fakeSearch = { configured: true, async search() { return { products: [...catalog.values()] }; }, async lookup() { throw new Error("no lookup"); } };
  const built = await buildCuratedRun({ story: michael, picks, walmart: fakeSearch, questionnaire, trendTable: [], today: TODAY });
  assert.ok(built.run, JSON.stringify(built.failures));
  assert.ok(built.warnings.some(w => /Item 2003 "Boys' Craft Kit" .*"Boys'" names the other gender \(the recipient is female\)/.test(w)));
});

test("R2: the nothing-found line says when everything was made for the other gender", async () => {
  const walmart = fakeWalmart({ results: args => [P(`${args.query.length}1`, "Dove Men+Care Gift Set For Men", { price: 20 }), P(`${args.query.length}2`, "Men's Shaving Kit", { price: 25 })] });
  const { ctx } = chat({ answers: { gender: "Female" }, walmart });
  const out = await rescueSelection(ctx, { questionnaire, research, surprise: true });
  assert.equal(out.presented, null);
  assert.equal(out.ui.reason, "gender");
  assert.match(out.ui.detail, /was made for men\.$/);
  assert.ok(!out.ui.buttons.some(b => b.action === "exclusion"), "nothing to remove");
});

test("R3: the wider age rule: toddler and baby words, adults, kids, and the year-old forms; unknown age never", () => {
  const at = (name, age) => ageMismatch({ name }, age);
  // The real Christmas run, for an 8-year-old.
  assert.ok(at("Step2 Love & Care Toddler Toy Kitchen", 8));
  assert.ok(at("LEGO Botanicals Flower Bouquet Building Set for Adults", 8));
  assert.ok(at("Toy for 3 Year Old Girl", 8));
  assert.ok(at("Food Toys for Toddlers 3+ Year", 8), "the toddler word speaks past an open floor");
  assert.equal(at("Toy for 3 Year Old Girl", 4), null, "one year either side");
  assert.equal(at("Toy for 3 Year Old Girl", 2), null);
  assert.ok(at("Toy for 3 Year Old Girl", 5));
  assert.equal(at("Gifts for 5 6 7 8 9 Year Old Girls", 8), null, "a list: its lowest to its highest");
  assert.ok(at("Gifts for 5 6 7 8 9 Year Old Girls", 12));
  assert.equal(at("Science Kit for 5-9 Year Olds", 8), null);
  assert.ok(at("Science Kit for 5-9 Year Olds", 10));
  assert.equal(at("Craft Kit 3+ Year Old", 8), null, "a floor");
  assert.ok(at("Craft Kit 10+ Year Old", 8));
  assert.ok(at("Baby Doll Stroller", 8));
  assert.equal(at("Baby Doll Stroller", 4), null, "5 and under");
  assert.equal(at("Baby Shark Toy, Ages 3-10", 8), null, "a bounded range that includes them decides");
  assert.equal(at("Adult Coloring Book", 30), null);
  assert.ok(at("Puzzle for Kids", 16));
  assert.equal(at("Puzzle for Kids", 15), null);
  // A name that names both is for both.
  assert.equal(at("Crayola Paint by Number Kit for Kids & Adults, 20 Templates", 8), null);
  assert.equal(at("Crayola Paint by Number Kit for Kids & Adults, 20 Templates", 40), null);
  assert.equal(at("Family Board Game for All Ages, for Kids", 30), null);
  for (const name of ["Step2 Toddler Toy Kitchen", "Building Set for Adults", "Toy for 3 Year Old Girl", "Puzzle for Kids"]) assert.equal(at(name, null), null, `${name}: unknown age`);
});

/** A chat whose products are all looked at in detail, for present_recommendations. */
function presentable({ answers = {}, products = [], walmart = fakeWalmart() } = {}) {
  const c = chat({ answers, walmart });
  c.ctx.remember(products, true);
  return c;
}
const present = async (ctx, input) => JSON.parse((await runTool(ctx, "present_recommendations", input)).content);
const many = (from, n, over = {}) => Array.from({ length: n }, (_, i) => P(from + i, `Item ${from + i} ${["mist", "candle", "robe", "tray", "mug", "socks", "journal", "lotion"][i % 8]}`, { brand: `B${from + i}`, category: `Cat ${i}`, ...over }));

test("R4: in the model's own picks an item with fewer than 10 reviews is dropped with a note; the last resort allows it", async () => {
  const products = [P(1, "Thin Top Kit", { price: 90, reviews: 3 }), P(2, "Good Alternative", { price: 80, rating: 4.8, reviews: 500 }), P(3, "Thin Alternative", { reviews: 0 }),
    ...many(10, 8)];
  const { ctx } = presentable({ products });
  const out = await present(ctx, { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "2", reason: "A well-loved pick that suits her routine." }, { item_id: "3", reason: "A newer pick with few reviews yet." }, { item_id: "10", reason: "Another good pick for her." }],
    bundles: [{ title: "Pair", reason: "Two.", item_ids: ["3", "11"] }, { title: "Other pair", reason: "Two more.", item_ids: ["12", "13"] }] });
  assert.equal(out.shown, true, JSON.stringify(out));
  const rec = ctx.result.presented;
  assert.equal(rec.topPick.product.id, "2", "the best alternative leads");
  assert.ok(![rec.topPick, ...rec.alternatives].some(a => ["1", "3"].includes(a.product.id)));
  assert.ok(!rec.bundles.some(b => b.title === "Pair"), "the model's bundle holding one is dropped (the rules may still use a thin item last)");
  assert.ok(out.dropped.filter(d => d.includes("has fewer than 10 reviews")).length >= 3);
  assert.equal(ctx.presentFailures, 0);
  // Repair (after two failures): allowed.
  const r = presentable({ products });
  r.ctx.presentFailures = 2;
  const forced = await present(r.ctx, { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "3", reason: "A newer pick with few reviews yet." }, { item_id: "10", reason: "Another good pick for her." }], bundles: [{ title: "Pair", reason: "Two.", item_ids: ["3", "11"] }] });
  assert.equal(forced.shown, true);
  assert.equal(r.ctx.result.presented.topPick.product.id, "1");
});

test("R5: bundles of a set size asked for and none of the model's stands: sent back once, without counting towards repair", async () => {
  const products = [P(1, "Unicorn Art Studio", { price: 45 }), ...many(10, 30, { price: 20 })];
  const answers = { relationship: "Niece/nephew", age: 8, occasion: "Christmas", interests: ["Arts & crafts"], budget: 200, gift_type: "Curated bundle", bundle_size: 5 };
  const { ctx } = presentable({ answers, products });
  const input = { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "10", reason: "A first good pick." }, { item_id: "11", reason: "A second good pick." }, { item_id: "12", reason: "A third good pick." }],
    bundles: [{ title: "Three", reason: "x", item_ids: ["13", "14", "15"] }, { title: "Three more", reason: "x", item_ids: ["16", "17", "18"] }] };
  const first = await present(ctx, input);
  assert.match(first.error, /^Not shown yet/);
  assert.ok(first.problems.some(p => p.includes("asked for 5 items per bundle; this one has 3")));
  assert.ok(first.problems.includes("Every bundle needs exactly 5 items."));
  assert.equal(ctx.presentFailures, 0, "not towards repair");
  const second = await present(ctx, input);
  assert.equal(second.shown, true, "the second time the rules fill in, as before: " + JSON.stringify(second));
  assert.ok(ctx.result.presented.bundles.every(b => b.items.length === 5 && b.origin === "rules"));
  // One good bundle is enough: no bounce.
  const ok = presentable({ answers, products });
  const good = await present(ok.ctx, { ...input, bundles: [...input.bundles, { title: "Five", reason: "x", item_ids: ["20", "21", "22", "23", "24"] }] });
  assert.equal(good.shown, true);
  // A brief without a set size, whose one bundle is too big: no bounce either (the top pick uses the budget, so R6 stays out).
  const either = presentable({ answers: { ...answers, gift_type: "Either", bundle_size: undefined }, products: [P(1, "Unicorn Art Studio", { price: 90 }), ...products.slice(1)] });
  assert.equal((await present(either.ctx, { ...input, bundles: [{ title: "Five", reason: "x", item_ids: ["13", "14", "15", "16", "17"] }] })).shown, true);
});

test("R6: a small top pick against $60 or more is sent back once to look higher; not for bundles, small budgets, a fair price, or after a high search", async () => {
  const products = [P(1, "Rose Hand Cream", { price: 16.9 }), P(2, "Silk Robe", { price: 70 }), ...many(10, 12, { price: 15 })];
  const input = { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "10", reason: "A first good pick." }, { item_id: "11", reason: "A second good pick." }, { item_id: "12", reason: "A third good pick." }],
    bundles: [{ title: "Pair", reason: "A second good pick.", item_ids: ["13", "14"] }] };
  const { ctx } = presentable({ products });
  const first = await present(ctx, input);
  assert.equal(first.error, "Not shown yet: the top pick costs $16.90 of a $150 budget. Search once or twice with min_price 60 for a bigger gift of another kind that fits what they love (other words than the searches already run), then present again. If nothing well reviewed turns up, present your pick again and say in its reason that nothing better reviewed was found higher up.");
  assert.equal(ctx.presentFailures, 0, "not towards repair");
  assert.equal((await present(ctx, input)).shown, true, "the second presentation stands whatever the top pick costs");
  // Not for a bundle brief, under $60, a top pick at 40% or more, or when the model itself searched from 40% up.
  const bundleBrief = presentable({ answers: { gift_type: "Curated bundle", bundle_size: 3 }, products });
  assert.notEqual((await present(bundleBrief.ctx, { ...input, bundles: [{ title: "Three", reason: "x", item_ids: ["13", "14", "15"] }] })).error?.startsWith("Not shown yet: the top pick"), true);
  const small = presentable({ answers: { budget: 50 }, products });
  assert.equal((await present(small.ctx, input)).shown, true);
  const fair = presentable({ products: [...products.slice(1), P(1, "Rose Hand Cream", { price: 60 })] });
  assert.equal((await present(fair.ctx, input)).shown, true);
  const searched = presentable({ products });
  await runTool(searched.ctx, "search_products", { query: "foot spa", min_price: 60 });
  assert.equal((await present(searched.ctx, input)).shown, true);
  // The server's own pre-search (with its upper band) does not count as the model's search.
  const pre = presentable({ products });
  await preSearch(pre.ctx);
  assert.match((await present(pre.ctx, input)).error ?? "", /^Not shown yet: the top pick/);
  // A later set in the same chat (the shopper may have asked for something smaller): not sent back.
  const later = presentable({ products });
  later.db.prepare("INSERT INTO recommendations (session_id, version, payload_json) VALUES (?, 1, '{}')").run(later.id);
  assert.equal((await present(later.ctx, input)).shown, true);
});

test("a bundle brief whose top bundle totals under 40% of the budget is sent back once to swap in bigger items", async () => {
  const products = [P(1, "Unicorn Art Studio", { price: 45 }), ...many(10, 30, { price: 12 }), ...many(50, 5, { price: 30 })];
  const answers = { relationship: "Niece/nephew", age: 8, occasion: "Christmas", interests: ["Arts & crafts"], budget: 200, gift_type: "Curated bundle", bundle_size: 5 };
  const input = { top_pick: { item_id: "1", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "10", reason: "A first good pick." }, { item_id: "11", reason: "A second good pick." }, { item_id: "12", reason: "A third good pick." }],
    bundles: [{ title: "Five small", reason: "x", item_ids: ["13", "14", "15", "16", "17"] }] };
  const { ctx } = presentable({ answers, products });
  const first = await present(ctx, input);
  assert.match(first.error, /^Not shown yet: the top bundle totals \$60\.00 of a \$200 budget\. Rebuild it so its total reaches at least half the budget/);
  assert.match(first.error, /keeping exactly 5 items/);
  assert.equal(ctx.presentFailures, 0, "not towards repair");
  assert.equal((await present(ctx, input)).shown, true, "the second presentation stands");
  // A top bundle at 40% or more is shown at once; so is any bundle when the shopper did not ask for a bundle.
  const fair = presentable({ answers, products });
  assert.equal((await present(fair.ctx, { ...input, bundles: [{ title: "Five bigger", reason: "x", item_ids: ["50", "51", "52", "13", "14"] }] })).shown, true);
  const either = presentable({ answers: { ...answers, gift_type: "Either", bundle_size: undefined }, products: [P(1, "Unicorn Art Studio", { price: 90 }), ...products.slice(1)] });
  assert.equal((await present(either.ctx, input)).shown, true);
});
