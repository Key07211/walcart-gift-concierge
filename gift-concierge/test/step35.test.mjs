// Step 35: Trending by category signal (the trend team's handoff of 2026-12-08). The category table is read; a keyword
// measured in a rising category can carry the flag even when it held steady itself; live chats search for such keywords
// too; the flag says what was measured; the assistant sees the signals but never the flag. Fakes only.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { isEligibleTrend, loadResearch, readCategorySignals, trendIsCurrent, withCategorySignals } from "../server/research.mjs";
import { createRunContext, risingSearches, runTool, trendSearch } from "../server/tools.mjs";
import { buildCuratedRun } from "../server/story-picks.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { trendSentence, trendSource } from "../web/trend-text.js";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)), { trendSupplement: config.trendSupplementFile });
const table = withCategorySignals(research.trends, research.categorySignals);
const TODAY = "2026-12-09";
const P = (id, name, over = {}) => ({ id: String(id), name, brand: `Brand ${id}`, price: 30, rating: 4.6, reviews: 300, image: "/x.jpg", thumbnail: "/x.jpg",
  category: "Gaming", categoryPath: "Gaming", url: `https://www.walmart.com/ip/${id}`, seller: "Walmart.com", soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], ...over });

test("C-1: the category table is read by category, with its counts; a keyword with no data is not measured", () => {
  const rows = research.categorySignals;
  assert.equal(rows.length, 4);
  const by = Object.fromEntries(rows.map(r => [r.scope, r]));
  assert.deepEqual(rows.map(r => [r.category, r.scope, r.direction]), [["Gaming", "Gaming accessories", "mostly_rising"], ["Toys & imaginative play", "Unicorn or rainbow toys", "mostly_rising"],
    ["Arts & crafts", "Craft kits", "mixed_or_stable"], ["Jewelry", "Gold-toned necklaces", "single_query_rising"]]);
  assert.deepEqual([by["Gaming accessories"].measured, by["Gaming accessories"].rising, by["Gaming accessories"].stable, by["Gaming accessories"].missing], [4, 3, 1, 0]);
  assert.deepEqual(by["Gaming accessories"].keywords.map(k => [k.term, k.direction, k.measured]),
    [["gaming mouse", "stable", true], ["gaming headset", "rising", true], ["gaming controller", "rising", true], ["gaming keyboard", "rising", true]]);
  assert.deepEqual(by["Craft kits"].keywords.find(k => k.term === "unicorn craft kit"), { id: "unicorn_craft_kit", term: "unicorn craft kit", direction: "unknown", measured: false });
  assert.deepEqual([by["Craft kits"].windowStart, by["Craft kits"].windowEnd], ["2026-11-01", "2026-11-22"]);
  assert.ok(rows.every(r => !("story_id" in r) && !("story" in r)), "the story id is dropped");
  // Which rows count: mostly_rising and single_query_rising; never mixed_or_stable.
  assert.deepEqual(rows.filter(r => r.counts).map(r => r.category), ["Gaming", "Toys & imaginative play", "Jewelry"]);
  // Two rows of one category and scope are both kept.
  const twice = readCategorySignals([{ questionnaire_category: "Gaming", matching_scope: "X", query_proxy_direction: "mostly_rising", source_keyword_ids: "a" },
    { questionnaire_category: "Gaming", matching_scope: "X", query_proxy_direction: "mixed_or_stable", source_keyword_ids: "a" }], [{ keyword_id: "a", search_term: "a", google_quality_status: "valid" }]);
  assert.equal(twice.length, 2);
});

test("C-2: eligible keywords: rising itself, or measured in a counting row; with today's files the category rows add gaming mouse and unicorn plush, and step 39's 10% floor adds three more", () => {
  const added = table.filter(t => isEligibleTrend(t) && t.direction !== "rising").map(t => t.topic).sort();
  assert.deepEqual(added, ["Pokemon cards", "body mist", "gaming mouse", "scrapbook kit", "unicorn plush"]);
  const entry = topic => table.find(t => t.topic === topic);
  assert.deepEqual(entry("gaming mouse").category, { scope: "Gaming accessories", rising: 3, measured: 4, name: "Gaming" });
  assert.equal(entry("gaming mouse").window_end, "2026-11-22", "its window and source come from the trend table");
  assert.match(entry("gaming mouse").source, /Google Trends/);
  assert.equal(isEligibleTrend(entry("scrapbook kit")), true, "step 39: its own searches rose 17%, whatever its row says");
  assert.equal(entry("scrapbook kit").category, undefined, "a mixed row still lends it no category claim");
  assert.equal(isEligibleTrend(entry("retro sneakers")), false, "flat searches and no counting row");
  assert.equal(entry("unicorn craft kit"), undefined, "not measured, and not in the trend table");
  assert.ok(isEligibleTrend(entry("gold necklace")) && !entry("gold necklace").category, "a rising keyword keeps its own sentence");
  assert.equal(table.filter(t => t.direction === "rising").length + 5, table.filter(isEligibleTrend).length);
});

function chat({ answers = {}, walmart = {} } = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const brief = { relationship: "Partner", age: 22, gender: "Male", occasion: "Birthday", interests: ["Gaming/PC gaming"], budget: 80, gift_type: "Either", delivery_deadline: "Flexible", shopping_day: TODAY, ...answers };
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify(brief)).lastInsertRowid);
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: table, session: { id, userId, recipientId: null, answers: brief, useCard: false }, limits: { walmartCallsPerRun: 50 } });
  return { db, ctx, id };
}

test("C-3: trend searches take eligible keywords: rising first by score, then category keywords; three at most; the pin records the category", async () => {
  assert.deepEqual(risingSearches(chat().ctx).map(t => t.topic), ["gaming keyboard", "gaming mouse"], "PC gaming: one rising keyword, then the category one");
  assert.deepEqual(risingSearches(chat({ answers: { interests: ["Gaming"] } }).ctx).map(t => t.topic), ["gaming headset", "gaming controller", "gaming keyboard"], "three at most, rising first");
  const plush = chat({ answers: { interests: ["Toys & imaginative play/Plushies"] } }).ctx;
  assert.deepEqual(risingSearches(plush).map(t => t.topic), ["unicorn toys", "LEGO Botanicals", "NeeDoh"], "the group's rising keywords fit the child interest and come first");
  assert.equal(risingSearches(plush, 10).at(-1).topic, "unicorn plush", "the category keyword after every rising one");
  assert.deepEqual(risingSearches(chat({ answers: { interests: ["Arts & crafts/DIY"] } }).ctx).map(t => t.topic), ["crochet kit", "scrapbook kit"], "rising itself first; then scrapbook kit, up 17% itself (step 39)");
  assert.deepEqual(risingSearches(chat({ answers: { shopping_day: "2027-01-15" } }).ctx), [], "the horizon still applies");
  assert.equal(config.limits.walmartCallsPerRun, 22);
  const walmart = { configured: true, async search() { return { products: [P(901, "Logitech G305 Wireless Gaming Mouse"), P(902, "Razer DeathAdder Mouse")] }; } };
  const { db, ctx, id } = chat({ walmart });
  const out = await trendSearch(ctx, table.find(t => t.topic === "gaming mouse"));
  assert.match(out.observation, /^3 of 4 related Google searches for gaming accessories rose \(window ending 2026-11-22\); "gaming mouse" itself held steady\.$/);
  assert.deepEqual({ ...db.prepare("SELECT topic, position, growth_pct, category_scope, category_rising, category_measured FROM session_trends WHERE session_id = ? AND item_id = '902'").get(id) },
    { topic: "gaming mouse", position: 2, growth_pct: null, category_scope: "Gaming accessories", category_rising: 3, category_measured: 4 });
});

test("C-4: the two sentences and source lines; a keyword rising itself keeps today's", () => {
  const cat = { topic: "gaming mouse", growthPct: null, windowEnd: "2026-11-22", category: { scope: "Gaming accessories", rising: 3, measured: 4 }, own: "stable" };
  assert.equal(trendSentence(cat), '3 of 4 related Google searches for gaming accessories rose (to Nov 22, 2026); "gaming mouse" itself held steady.');
  assert.equal(trendSource(cat), "Source: Google Trends, compiled by the team (category signal: 4 searches).");
  const pinned = { ...cat, walmartRank: 2, checkedOn: "2026-12-09" };
  assert.equal(trendSentence(pinned), '3 of 4 related Google searches for gaming accessories rose (to Nov 22, 2026); "gaming mouse" itself held steady. One of Walmart\'s best sellers for that search.');
  assert.equal(trendSource(pinned), "Source: Google Trends, compiled by the team (category signal: 4 searches); Walmart best-seller order, checked Dec 9, 2026.");
  const own = { topic: "gaming keyboard", growthPct: 30, windowEnd: "2026-11-22" };
  assert.equal(trendSentence(own), 'US searches for "gaming keyboard" rose about 30% (to Nov 22, 2026).');
  assert.equal(trendSource(own), "Source: Google Trends, compiled by the team.");
});

async function serve() {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, trendTable: research.trends, research, questionnaire, settings: { ...config, today: TODAY }, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Category Tester" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async url => (await fetch(base + url, { headers: { cookie } })).json();
  const liveChat = (products, pins = [], brief = {}) => {
    const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(user.id, JSON.stringify({ relationship: "Friend", occasion: "Birthday", budget: 80, gift_type: "Either", shopping_day: TODAY, ...brief })).lastInsertRowid);
    for (const p of products) db.prepare("INSERT INTO session_products (session_id, item_id, product_json) VALUES (?, ?, ?)").run(id, p.id, JSON.stringify(p));
    for (const [itemId, position] of pins) db.prepare(`INSERT INTO session_trends (session_id, item_id, topic, position, growth_pct, window_end, checked_on, category_scope, category_rising, category_measured)
      VALUES (?, ?, 'gaming mouse', ?, NULL, '2026-11-22', ?, 'Gaming accessories', 3, 4)`).run(id, itemId, position, TODAY);
    const payload = { topPick: { product: products[0], headline: "Top", reason: "A long enough reason." }, alternatives: products.slice(1, -2).map(p => ({ product: p, reason: "Good." })),
      bundles: [{ title: "Set", reason: "Fine.", items: products.slice(-2), total: 60 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" };
    db.prepare("INSERT INTO recommendations (session_id, version, payload_json) VALUES (?, 1, ?)").run(id, JSON.stringify(payload));
    return id;
  };
  return { server, call, liveChat };
}
// Step 43: the team's TikTok and Instagram samples ride along on a flag whose keyword was sampled (step43.test.mjs checks them); these tests compare the rest.
const plain = f => { if (!f) return f; const { social, ...rest } = f; return rest; };
const flagsOf = rec => Object.fromEntries([rec.topPick.product, ...rec.alternatives.map(a => a.product), ...rec.bundles.flatMap(b => b.items)].map(p => [p.id, plain(p.trending)]));

test("C-2/C-4 in a chat: a gaming mouse flagged by title and by pin with the category fields; a mixed row gives no flag; the horizon applies", async () => {
  const { server, call, liveChat } = await serve();
  try {
    const products = [P(1, "Razer DeathAdder Essential Gaming Mouse"), P(2, "Scrapbook Kit for Teens"), P(3, "Unicorn Plush Pillow"), P(4, "Gaming Keyboard, RGB"), P(5, "Logitech Gaming Mouse G203")];
    const f = flagsOf((await call(`/api/sessions/${liveChat(products, [["5", 3]])}`)).session.recommendations);
    const category = { scope: "Gaming accessories", rising: 3, measured: 4 };
    assert.deepEqual(f["1"], { topic: "gaming mouse", growthPct: null, windowEnd: "2026-11-22", category, own: "stable" }, "by its title");
    assert.deepEqual(f["2"], { topic: "scrapbook kit", growthPct: 17, windowEnd: "2026-11-22" }, "step 39: up 17% itself, so its own sentence; no category claim from the mixed row");
    assert.deepEqual(f["3"], { topic: "unicorn plush", growthPct: null, windowEnd: "2026-11-22", category: { scope: "Unicorn or rainbow toys", rising: 2, measured: 3 }, own: "stable" });
    assert.equal(f["4"].topic, "gaming keyboard"); assert.equal(f["4"].own, undefined, "a rising keyword keeps today's flag");
    assert.deepEqual(f["5"], { topic: "gaming mouse", growthPct: null, windowEnd: "2026-11-22", category, own: "stable", walmartRank: 3, checkedOn: TODAY }, "the pin, in a bundle");
    // Past the horizon (28 days after Nov 22), the title match no longer flags; the pin is the chat's own search.
    const late = flagsOf((await call(`/api/sessions/${liveChat(products, [], { shopping_day: "2027-01-15" })}`)).session.recommendations);
    assert.equal(late["1"], null);
    assert.equal(late["4"], null);
  } finally { server.close(); }
});

test("C-5: get_trending_gifts returns the category signals that fit the interests, mixed ones too, with the note", async () => {
  const run = async interests => JSON.parse((await runTool(chat({ answers: { interests } }).ctx, "get_trending_gifts", {})).content);
  const gaming = await run(["Gaming/Accessories"]);
  assert.deepEqual(gaming.category_signals, [{ category: "Gaming", scope: "Gaming accessories", direction: "mostly_rising", measured_searches: 4, rising: 3, stable: 1, missing: 0,
    window: "2026-11-01 to 2026-11-22", source: "Team research: Google Trends, US web search (category signal)" }]);
  assert.match(gaming.category_note, /mixed_or_stable signal supports no positive claim/);
  assert.match(gaming.category_note, /lead, not proof/);
  assert.match(gaming.category_note, /never write "trending now"/);
  const crafts = await run(["Arts & crafts/DIY", "Toys & imaginative play"]);
  assert.deepEqual(crafts.category_signals.map(s => [s.category, s.direction]), [["Toys & imaginative play", "mostly_rising"], ["Arts & crafts", "mixed_or_stable"]]);
  assert.equal((await run(["Beauty & self-care/Skincare"])).category_signals, undefined, "nothing for interests without a row");
  assert.ok(!JSON.stringify(gaming).match(/walmartRank|"own"/), "no flag for the assistant");
});

test("C-6: the story builder accepts a pin for an eligible keyword and refuses one from a mixed row", async () => {
  const maya = research.stories.find(s => s.id === "maya");
  const catalog = new Map([P(1001, "Wireless Gaming Controller", { price: 39.97 }), P(1002, "Mens Streetwear Hoodie"), P(1003, "Analog Wrist Watch for Men"), P(1004, "Cologne Gift Set for Men"), P(1005, "Gaming Chair Cushion"),
    ...Array.from({ length: 11 }, (_, i) => P(1006 + i, i === 0 ? "Razer DeathAdder Essential Gaming Mouse" : `Streetwear cap ${i}`, { price: 12, brand: `C${i}` })),
    P(1020, "Scrapbook Kit Deluxe", { price: 20 })].map(p => [p.id, p]));
  const picks = {
    top: { id: "1001", reason: "He games every night.", interest: "Gaming/Accessories" },
    alternatives: ["1002", "1003", "1004", "1005"].map(id => ({ id, reason: "A good pick for him." })),
    bundles: [["1006", "1007"], ["1008", "1009"], ["1010", "1011"], ["1012", "1013"], ["1014", "1015"]].map((ids, i) => ({ title: `Bundle ${i}`, reason: "Two things.", ids })),
    reserve: { singles: ["1016"], bundles: [] }, searches: [], sources: [{ query: "everything" }], greeting: "Happy birthday, {name}!",
    trending: [{ id: "1006", keyword: "gaming mouse" }]
  };
  const walmart = { configured: true, async search({ query }) { return { products: query === "gaming mouse" ? [P(77, "Other Mouse"), catalog.get("1006")] : [...catalog.values()] }; } };
  const ok = await buildCuratedRun({ story: maya, picks, walmart, questionnaire, trendTable: table, today: TODAY });
  assert.deepEqual(ok.failures, []);
  assert.deepEqual(ok.run.products.find(e => e.product.id === "1006").trending,
    { topic: "gaming mouse", growthPct: null, windowEnd: "2026-11-22", category: { scope: "Gaming accessories", rising: 3, measured: 4 }, own: "stable", walmartRank: 2, checkedOn: TODAY });
  const mixed = await buildCuratedRun({ story: maya, picks: { ...picks, reserve: { singles: ["1016", "1020"], bundles: [] }, trending: [{ id: "1020", keyword: "retro sneakers" }] }, walmart, questionnaire, trendTable: table, today: TODAY });
  assert.equal(mixed.run, null);
  assert.ok(mixed.failures.includes('Trending "retro sneakers" for item 1020: not a rising keyword in the team\'s table.'), JSON.stringify(mixed.failures));
});

test("the horizon still decides for a category keyword outside curated stories", () => {
  const mouse = table.find(t => t.topic === "gaming mouse");
  assert.equal(trendIsCurrent(mouse, "2026-12-20"), true);
  assert.equal(trendIsCurrent(mouse, "2026-12-21"), false);
});
