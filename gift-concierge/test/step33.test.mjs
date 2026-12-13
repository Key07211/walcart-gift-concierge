// Step 33: the stories built from picks we chose. A fake Walmart and a made-up picks file; no Claude, no real Walmart.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { buildCuratedRun, buildFromPicks, statedAges, storyAnswers } from "../server/story-picks.mjs";
import { deliveryNote, deliveryPlan } from "../server/delivery.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const story = id => research.stories.find(s => s.id === id);
const TODAY = "2026-12-09";
// A made-up team table: two rising keywords (one with an old window, to show a pinned flag ignores the date) and a falling one.
const trendTable = [
  { topic: "gaming controller", direction: "rising", score: 60, growthPct: 42, window_end: "2025-01-04" },
  { topic: "gaming keyboard", direction: "rising", score: 56, growthPct: 30, window_end: "2026-11-22" },
  { topic: "purple socks", direction: "falling", score: 20, growthPct: -12, window_end: "2026-11-22" }
];

const P = (id, name, price, over = {}) => ({ id: String(id), name, brand: "Brand", price, wasPrice: null, rating: 4.6, reviews: 150,
  image: `/img/${id}.jpg`, thumbnail: `/thumb/${id}.jpg`, categoryPath: "Gifts", category: "Gifts", categoryId: "1", url: `https://www.walmart.com/ip/${id}`,
  addToCartUrl: "", seller: "Walmart.com", soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], description: "", ...over });

/** Maya's catalog (budget $50, single gifts or bundles of 2 or 3): 23 items. */
function mayaCatalog() {
  const c = new Map();
  const add = (...a) => c.set(String(a[0]), P(...a));
  add(1001, "Wireless Gaming Controller for PC and Switch", 39.97);
  add(1002, "Mens Streetwear Pullover Hoodie", 29.9);
  add(1003, "Analog Wrist Watch for Men, Steel", 45);
  add(1004, "Cologne Gift Set for Men", 35);
  add(1005, "Gaming Controller Thumb Grip Pack", 12.5);
  for (let id = 1006; id <= 1023; id++) add(id, `Gift item ${id} streetwear cap`, 12);
  add(1008, "Compact Gaming Keyboard, RGB", 14);
  return c;
}
const mayaPicks = () => ({
  top: { id: "1001", reason: "He games every night; a better controller is a daily upgrade.", interest: "Gaming/Accessories" },
  alternatives: [
    { id: "1002", reason: "Fits his streetwear style.", interest: "Fashion & accessories/Streetwear" },
    { id: "1003", reason: "A clean everyday watch.", interest: "Fashion & accessories/Watches" },
    { id: "1004", reason: "A fresh scent for going out.", interest: "Beauty & self-care/Fragrances" },
    { id: "1005", reason: "Small, useful, gamer-approved.", interest: "Gaming/Accessories" }],
  bundles: [
    { title: "Desk upgrade", reason: "Two things for his setup.", ids: ["1006", "1007"] },
    { title: "Keys and caps", reason: "A keyboard and two caps.", ids: ["1008", "1009", "1010"] },
    { title: "Two caps", reason: "Caps.", ids: ["1011", "1012"] },
    { title: "More caps", reason: "Caps again.", ids: ["1013", "1014"] },
    { title: "Last caps", reason: "Caps once more.", ids: ["1015", "1016"] }],
  reserve: { singles: ["1017", "1018", "1019", "1020", { id: "1021", reason: "A spare one.", interest: "Fashion & accessories/Streetwear" }], bundles: [{ title: "Spare pair", ids: ["1022", "1023"] }] },
  trending: [{ id: "1001", keyword: "gaming controller" }, { id: "1008", keyword: "Gaming Keyboard" }],
  searches: ["gaming controller", "mens streetwear hoodie", "streetwear cap"],
  sources: [{ query: "story items" }],
  greeting: "Happy birthday, {name}! Level up.",
  open: null, follow_up: { question: "Does he play on PC or console?", options: ["PC", "Console"] }
});
/**
 * A Walmart stand-in over a catalog, answering searches only (the --picks build never looks items up): best-seller lists
 * by Trending keyword, `sets` for chosen queries, and for any other query the whole catalog (minus `omit`) in the
 * price range asked. It counts its calls.
 */
function fakeWalmart(catalog, { best = null, omit = [], sets = {} } = {}) {
  const calls = { lookup: [], search: [], stores: 0 };
  const lists = best ?? { "gaming controller": ["9001", "9002", "1001"], "gaming keyboard": ["1008"] };
  return {
    configured: true, calls,
    async lookup(ids) { calls.lookup.push(ids.length); throw new Error("lookup is not used in --picks mode"); },
    async search({ query, sort, limit, minPrice, maxPrice }) {
      calls.search.push({ query, sort, limit, minPrice, maxPrice });
      if (sets[query]) return { products: sets[query] };
      if (lists[query.toLowerCase()]) return { products: lists[query.toLowerCase()].map(id => catalog.get(id) ?? P(id, `Other ${id}`, 20)) };
      return { products: [...catalog.values()].filter(p => !omit.includes(p.id) && (minPrice == null || p.price >= minPrice) && (maxPrice == null || p.price <= maxPrice)) };
    },
    async stores() { calls.stores++; return { stores: [{ name: "Test Supercenter", address: "1 Main St", city: "Berkeley", state: "CA", zip: "94704" }] }; }
  };
}
const build = async ({ id = "maya", picks = mayaPicks(), catalog = mayaCatalog(), walmart } = {}) =>
  buildCuratedRun({ story: story(id), picks, walmart: walmart ?? fakeWalmart(catalog), questionnaire, trendTable, today: TODAY });

test("a clean build writes the run in a recorded run's shape, with pinned flags checked against both sources", async () => {
  const catalog = mayaCatalog(), walmart = fakeWalmart(catalog);
  const { run, failures, warnings, rows, totals } = await build({ catalog, walmart });
  assert.deepEqual(failures, []);
  assert.deepEqual(warnings, []);
  assert.deepEqual(walmart.calls.lookup, [], "no lookup");
  assert.deepEqual(walmart.calls.search, [
    { query: "gaming controller", sort: "bestseller", limit: 25, minPrice: undefined, maxPrice: undefined },
    { query: "gaming keyboard", sort: "bestseller", limit: 25, minPrice: undefined, maxPrice: undefined },
    { query: "story items", sort: "bestseller", limit: 25, minPrice: undefined, maxPrice: undefined }], "the Trending searches first (no price limit), then the sources");
  assert.equal(run.curated, true); assert.ok(run.builtAt); assert.equal(run.greeting, "Happy birthday, {name}! Level up.");
  const p = run.payload;
  assert.equal(p.source, "agent"); assert.equal(p.curated, true);
  assert.equal(p.topPick.product.id, "1001"); assert.deepEqual(p.topPick.matchedInterests, ["Gaming/Accessories"]); assert.equal(p.topPick.headline, "For their love of Gaming");
  assert.deepEqual(p.alternatives.map(a => [a.product.id, a.matchedInterest]), [["1002", "Fashion & accessories/Streetwear"], ["1003", "Fashion & accessories/Watches"], ["1004", "Beauty & self-care/Fragrances"], ["1005", "Gaming/Accessories"]]);
  assert.deepEqual(p.bundles.map(b => [b.title, b.items.map(i => i.id), b.total]), [["Desk upgrade", ["1006", "1007"], 24], ["Keys and caps", ["1008", "1009", "1010"], 38], ["Two caps", ["1011", "1012"], 24], ["More caps", ["1013", "1014"], 24], ["Last caps", ["1015", "1016"], 24]]);
  assert.deepEqual(p.shown, ["1001", "1002", "1003", "1004", "1005", ...Array.from({ length: 11 }, (_, i) => String(1006 + i))]);
  assert.deepEqual(p.reserve.singles.map(r => [r.product.id, r.reason ?? null]), [["1017", null], ["1018", null], ["1019", null], ["1020", null], ["1021", "A spare one."]]);
  assert.deepEqual(p.reserve.bundles.map(b => [b.title, b.items.map(i => i.id), b.total]), [["Spare pair", ["1022", "1023"], 24]]);
  assert.equal(p.open, null); assert.deepEqual(p.followUp, { question: "Does he play on PC or console?", options: ["PC", "Console"] });
  // Delivery: the server's own functions, for this brief on the story's day, with the nearest store.
  const { answers } = storyAnswers(questionnaire, story("maya"));
  assert.deepEqual(p.delivery, deliveryNote(deliveryPlan(answers), { name: "Test Supercenter", address: "1 Main St", city: "Berkeley", state: "CA", zip: "94704" }));
  assert.equal(p.delivery.urgency, "rush");
  // Products: all 23, detailed; the two Trending ones carry their pin (the product itself stays as Walmart gave it).
  assert.equal(run.products.length, 23); assert.ok(run.products.every(e => e.detailed));
  assert.deepEqual(run.products.find(e => e.product.id === "1001").trending, { topic: "gaming controller", growthPct: 42, windowEnd: "2025-01-04", walmartRank: 3, checkedOn: TODAY });
  assert.deepEqual(run.products.find(e => e.product.id === "1008").trending, { topic: "gaming keyboard", growthPct: 30, windowEnd: "2026-11-22", walmartRank: 1, checkedOn: TODAY });
  assert.ok(!("trending" in run.products.find(e => e.product.id === "1001").product));
  assert.equal(run.products.filter(e => e.trending).length, 2);
  // The replay: a search and a found step per line, with only the story's own products credited.
  assert.deepEqual(run.progress.map(s => [s.type, s.query, s.count ?? s.maxPrice]), [["search", "gaming controller", 50], ["found", "gaming controller", 3], ["search", "mens streetwear hoodie", 50], ["found", "mens streetwear hoodie", 3], ["search", "streetwear cap", 50], ["found", "streetwear cap", 17]]);
  assert.deepEqual(run.progress[1].thumbnails, ["/thumb/1001.jpg", "/thumb/1005.jpg", "/thumb/1008.jpg"]);
  assert.equal(rows.length, 16); assert.equal(rows[0].trending, "gaming controller #3"); assert.equal(totals.length, 5);
});

test("each stop rule stops the story with its message; every failure is listed", async () => {
  const stops = async (edit, pattern, { id = "maya", picks = mayaPicks(), walmartOptions } = {}) => {
    const catalog = id === "maya" ? mayaCatalog() : michaelCatalog();
    edit(catalog, picks);
    const result = await buildCuratedRun({ story: story(id), picks, walmart: fakeWalmart(catalog, walmartOptions), questionnaire, trendTable, today: TODAY });
    assert.equal(result.run, null, String(pattern));
    assert.ok(result.failures.some(f => pattern.test(f)), `${pattern} in ${JSON.stringify(result.failures)}`);
  };
  await stops(c => { c.get("1002").price = 60; }, /^Item 1002 "Mens Streetwear Pullover Hoodie" \(alternative\): \$60\.00 is over the budget of \$50\.00\.$/);
  await stops(c => { c.get("1020").price = 51; }, /Item 1020 .*\(reserve single\): \$51\.00 is over the budget/);
  await stops(c => { for (const id of ["1008", "1009", "1010"]) c.get(id).price = 20; }, /^Bundle 2 "Keys and caps": the total \$60\.00 is over the budget of \$50\.00\.$/);
  await stops((c, p) => { p.bundles[2].ids.push("1017", "1018"); }, /Bundle 3 "Two caps": 4 items; this story's bundles have 2 or 3\./);
  await stops((c, p) => { p.bundles[3].ids = ["1013", "1009"]; }, /Item 1009 .* is in bundles 2 and 4\./);
  await stops((c, p) => { p.bundles[0].ids = ["1001", "1007"]; }, /The top bundle "Desk upgrade" holds the top pick \(1001\)\./);
  await stops(c => { c.get("1005").name = "Pro Gaming Headset"; }, /Item 1005 "Pro Gaming Headset" \(alternative\): the brief excludes "headsets"\./);
  await stops(c => { c.get("1004").name = "Festive Cologne Gift Set"; }, /"Festive" is a Christmas-season word and this story is for Birthday\./);
  await stops(c => { c.get("1011").name = "Santa Hat Cap"; }, /"Santa" is a Christmas-season word/);
  await stops(c => { c.get("1003").name = "Replacement Watch Band 22mm, Silicone"; }, /Item 1003 .*: not a gift on its own/);
  await stops(c => { c.get("1012").name = "Beard Oil Refill Pack"; }, /Item 1012 .*: not a gift on its own/);
  await stops(c => { c.get("1004").name = "Cologne Spray, Wine Scented"; }, /never recommends/);
  await stops(() => {}, /^Item 1019 \(reserve single\) was not in any of the story's searches; add a source that finds it\.$/, { walmartOptions: { omit: ["1019"] } });
  await stops((c, p) => { p.sources = []; }, /^Item 1002 \(alternative\) was not in any of the story's searches/);
  await stops((c, p) => { p.sources = [{ query: "story items", sort: "cheapest" }]; }, /^Source 1 \("story items"\): sort "cheapest" is not one of/);
  await stops((c, p) => { p.trending.push({ id: "1002", keyword: "purple socks" }); }, /^Trending "purple socks" for item 1002: not a rising keyword in the team's table\.$/);
  await stops(() => {}, /^Trending "gaming controller" for item 1001 "Wireless Gaming Controller for PC and Switch": not among Walmart's 2 best sellers for that search\.$/,
    { walmartOptions: { best: { "gaming controller": ["9001", "9002"], "gaming keyboard": ["1008"] } } });
  await stops((c, p) => { p.trending.push({ id: "5555", keyword: "gaming controller" }); }, /Trending entry 5555 \("gaming controller"\) is not one of this story's products\./);
  // Ages, for Michael's 8-year-old niece (and season words are fine in a Christmas story).
  await stops(c => { c.get("2003").name = "Dinosaur Picture Book, Ages 3-5"; }, /Item 2003 "Dinosaur Picture Book" .*: its stated ages \(3-5\) leave out an 8-year-old\./, { id: "michael", picks: michaelPicks() });
  await stops(c => { c.get("2004").name = "Teen Makeup Kit for Ages 13+"; }, /its stated ages \(13\+\) leave out an 8-year-old/, { id: "michael", picks: michaelPicks() });
  await stops(c => { c.get("2005").name = "Baby Rattle 6-18 Months"; }, /leave out an 8-year-old/, { id: "michael", picks: michaelPicks() });
  await stops((c, p) => { p.bundles[0].ids.pop(); }, /Bundle 1 ".*": 4 items; this story's bundles have 5\./, { id: "michael", picks: michaelPicks() });
  // Several problems: all listed.
  const catalog = mayaCatalog(); catalog.get("1002").price = 60; catalog.get("1004").name = "Holiday Cologne Set";
  const both = await buildCuratedRun({ story: story("maya"), picks: mayaPicks(), walmart: fakeWalmart(catalog), questionnaire, trendTable, today: TODAY });
  assert.equal(both.failures.length, 2);
});

function michaelCatalog() {
  const c = new Map();
  c.set("2001", P(2001, "Unicorn Art Studio, Christmas Edition, Ages 6+", 45));
  for (let id = 2002; id <= 2016; id++) c.set(String(id), P(id, `Rainbow craft item ${id}`, 10));
  return c;
}
const michaelPicks = () => ({
  top: { id: "2001", reason: "Unicorns and art, made for her age.", interest: "Arts & crafts" },
  alternatives: [], bundles: [{ title: "Rainbow studio", reason: "Five ways to make rainbows.", ids: ["2002", "2003", "2004", "2005", "2006"] },
    { title: "Craft box", reason: "More crafts.", ids: ["2007", "2008", "2009", "2010", "2011"] },
    { title: "Craft box two", reason: "Even more.", ids: ["2012", "2013", "2014", "2015", "2016"] }],
  reserve: { singles: [], bundles: [] }, trending: [], searches: ["rainbow craft"], sources: [{ query: "rainbow crafts", min: 5, max: 200 }], greeting: "Merry Christmas, {name}!", open: "bundle", follow_up: null
});

test("ages: what a name states, and Christmas words in a Christmas story", async () => {
  assert.deepEqual(statedAges("Book, Ages 3-5"), { min: 3, max: 5 });
  assert.deepEqual(statedAges("Kit for ages 8 to 12"), { min: 8, max: 12 });
  assert.deepEqual(statedAges("Puzzle Ages 6+"), { min: 6, max: null });
  assert.deepEqual(statedAges("Blocks, 3-5 years"), { min: 3, max: 5 });
  assert.equal(statedAges("Speaker, 3-Pack, 12 hours"), null);
  const { run, failures, warnings } = await build({ id: "michael", picks: michaelPicks(), catalog: michaelCatalog() });
  assert.deepEqual(failures, [], "Christmas Edition is fine for Christmas, and Ages 6+ includes an 8-year-old");
  assert.ok(run);
  assert.ok(warnings.some(w => /0 alternatives/.test(w)));
});

test("each id takes its product from the first result set that holds it: Trending searches first, then sources in order", async () => {
  const catalog = mayaCatalog();
  const picks = mayaPicks();
  picks.sources = [{ query: "hoodies", min: 15, max: 50, sort: "customerRating" }, { query: "story items" }];
  const walmart = fakeWalmart(catalog, { sets: {
    // A source that also holds the top pick (at another price) and the hoodie from a marketplace seller at $32.83.
    hoodies: [{ ...catalog.get("1001"), price: 44 }, { ...catalog.get("1002"), price: 32.83, seller: "Marketplace", soldByWalmart: false }],
    // The later source holds the hoodie too, from Walmart: the earlier one still wins.
    "story items": [...catalog.values()].map(p => (p.id === "1002" ? { ...p, price: 9.97 } : p)) } });
  const { run, failures, warnings } = await build({ picks, walmart });
  assert.deepEqual(failures, []);
  assert.equal(run.payload.topPick.product.price, 39.97, "the Trending search came first");
  assert.equal(run.payload.alternatives[0].product.price, 32.83, "the first source came before the second");
  assert.ok(warnings.some(w => /Item 1002 .*sold by Marketplace, not Walmart/.test(w)));
  assert.deepEqual(walmart.calls.search.slice(2), [{ query: "hoodies", sort: "customerRating", limit: 25, minPrice: 15, maxPrice: 50 }, { query: "story items", sort: "bestseller", limit: 25, minPrice: undefined, maxPrice: undefined }]);
  assert.deepEqual(walmart.calls.lookup, []);
});

test("warnings (few reviews, a marketplace seller) do not stop the story", async () => {
  const catalog = mayaCatalog();
  catalog.get("1002").reviews = 4;
  Object.assign(catalog.get("1004"), { soldByWalmart: false, seller: "Acme Outlet" });
  const { run, failures, warnings } = await build({ catalog });
  assert.deepEqual(failures, []);
  assert.ok(run);
  assert.deepEqual(warnings, ['Item 1002 "Mens Streetwear Pullover Hoodie" (alternative): 4 reviews.', 'Item 1004 "Cologne Gift Set for Men" (alternative): sold by Acme Outlet, not Walmart.']);
});

test("the --picks build writes only the stories that passed; every other story in the file is kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "picks-"));
  try {
    const picksFile = path.join(dir, "story-picks.json"), outFile = path.join(dir, "runs.json");
    const bad = michaelPicks(); bad.top.id = "9999";
    fs.writeFileSync(picksFile, JSON.stringify({ stories: { maya: mayaPicks(), michael: bad } }));
    fs.writeFileSync(outFile, JSON.stringify({ _note: "keep", stories: { david: { recordedAt: "2026-12-01", payload: { source: "agent" } }, michael: { recordedAt: "old" } } }));
    const catalog = new Map([...mayaCatalog(), ...michaelCatalog()]);
    const lines = [], log = { log: s => lines.push(s), error: s => lines.push(`ERR ${s}`), table: rows => lines.push(`TABLE ${rows.length}`) };
    const code = await buildFromPicks({ picksFile, outFile, walmart: fakeWalmart(catalog), research, questionnaire, trendTable, today: TODAY, log });
    assert.equal(code, 1, "michael stopped");
    const out = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(out._note, "keep");
    assert.deepEqual(Object.keys(out.stories).sort(), ["david", "maya", "michael"]);
    assert.deepEqual(out.stories.david, { recordedAt: "2026-12-01", payload: { source: "agent" } });
    assert.deepEqual(out.stories.michael, { recordedAt: "old" }, "a story that stopped is not written");
    assert.equal(out.stories.maya.curated, true);
    assert.ok(lines.includes("ERR   STOP: Item 9999 (top pick) was not in any of the story's searches; add a source that finds it."));
    // Only one story named: the others untouched.
    const again = await buildFromPicks({ only: "maya", picksFile, outFile, walmart: fakeWalmart(catalog), research, questionnaire, trendTable, today: TODAY, log });
    assert.equal(again, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(outFile, "utf8")).stories.michael, { recordedAt: "old" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

async function serve(runs, walmart) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart, client: null, momentum: {}, trendTable, research, questionnaire, settings: { ...config, today: TODAY }, storyRuns: () => runs, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Pin Tester" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => { const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  return { db, server, call, user };
}

// Step 43: the team's TikTok and Instagram samples ride along on a flag whose keyword was sampled (step43.test.mjs checks them); these tests compare the rest.
const noSocial = f => { if (!f) return f; const { social, ...rest } = f; return rest; };
test("a curated story chat shows the pinned flags whatever the date; a non-story chat does not get them", async () => {
  const catalog = mayaCatalog();
  const { run } = await build({ catalog });
  const walmart = fakeWalmart(catalog);
  const { db, server, call, user } = await serve({ maya: run }, walmart);
  try {
    const created = await call("/api/sessions", { story: "maya" });
    assert.equal(created.body.prepared, true);
    const rec = (await call(`/api/sessions/${created.body.id}`)).body.session.recommendations;
    // The controller's keyword window ended in January 2025: far past the 28 days, yet the pin shows.
    assert.deepEqual(noSocial(rec.topPick.product.trending), { topic: "gaming controller", growthPct: 42, windowEnd: "2025-01-04", walmartRank: 3, checkedOn: TODAY });
    assert.equal(rec.bundles[1].items[0].trending.walmartRank, 1);
    // "Gaming Controller Thumb Grip Pack" names a rising keyword, but it has no pin: no flag (no title match here).
    assert.equal(rec.alternatives[3].product.trending, null);
    assert.equal(rec.bundles[0].items[0].trending, null);
    // The details route gives the same pin.
    const details = await call(`/api/sessions/${created.body.id}/items/1001`);
    assert.equal(details.status, 200);
    assert.equal(details.body.product.trending.walmartRank, 3);
    // A non-story chat showing the same products: the ordinary rule (by title and date), never the pin.
    const plain = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(user.id, JSON.stringify({ relationship: "Friend", occasion: "Birthday", budget: 50, gift_type: "Either", shopping_day: "2026-12-05" })).lastInsertRowid);
    db.prepare("INSERT INTO recommendations (session_id, version, payload_json) VALUES (?, 1, ?)").run(plain, JSON.stringify(run.payload));
    const other = (await call(`/api/sessions/${plain}`)).body.session.recommendations;
    assert.equal(other.topPick.product.trending, null, "the controller keyword's window is too old for the ordinary rule");
    assert.deepEqual(noSocial(other.bundles[1].items[0].trending), { topic: "gaming keyboard", growthPct: 30, windowEnd: "2026-11-22" }, "the keyboard by its title, with no Walmart half");
  } finally { server.close(); }
});

test("Refresh in a curated story draws from its reserve only, and says when it is used up, without searching", async () => {
  const catalog = mayaCatalog();
  // Extra products the chat knows of, which a recorded run's Refresh could fall back on: a curated one never does.
  const { run } = await build({ catalog });
  run.products.push({ product: P(1500, "Gaming mouse pad XL", 15), detailed: false });
  const walmart = fakeWalmart(catalog);
  const { server, call } = await serve({ maya: run }, walmart);
  try {
    const { id } = (await call("/api/sessions", { story: "maya" })).body;
    const searchesBefore = walmart.calls.search.length;
    const first = await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.equal(first.body.refreshed, true);
    assert.deepEqual(first.body.recommendations.alternatives.map(a => a.product.id), ["1017", "1018", "1019", "1020"]);
    assert.equal(first.body.recommendations.topPick.product.id, "1001");
    const second = await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.deepEqual(second.body.recommendations.alternatives.map(a => a.product.id), ["1021"]);
    const third = await call(`/api/sessions/${id}/refresh`, { side: "single" });
    assert.equal(third.body.refreshed, false, "the reserve is used up: the page says so");
    const bundles = await call(`/api/sessions/${id}/refresh`, { side: "bundle" });
    assert.deepEqual(bundles.body.recommendations.bundles.map(b => b.title), ["Desk upgrade", "Spare pair"]);
    assert.equal((await call(`/api/sessions/${id}/refresh`, { side: "bundle" })).body.refreshed, false);
    assert.equal(walmart.calls.search.length, searchesBefore, "no search");
  } finally { server.close(); }
});
