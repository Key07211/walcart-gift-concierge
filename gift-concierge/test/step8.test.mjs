import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/db.mjs";
import { validateAnswers } from "../server/brief.mjs";
import { bundleTargets } from "../server/agent.mjs";
import { createRunContext, runTool } from "../server/tools.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { topUpStoryRun } from "../scripts/data/bundles.mjs";
import { mergeTestProducts, openSnapshotDb, snapshotWriter } from "../scripts/data/snapshot.mjs";
import { buildUpload, UPLOAD_SOURCE } from "../scripts/data/upload.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

let nextId = 5000;
const product = (name, over = {}) => {
  const id = String(nextId++);
  return { id, name: `No. ${id} ${name}`, brand: `Brand ${id}`, price: 6 + (Number(id) % 9), wasPrice: null, rating: 4.4, reviews: 90, image: "https://i5.walmartimages.com/x.jpg",
    thumbnail: "https://i5.walmartimages.com/x.jpg", categoryPath: `Toys/Kind ${id}`, category: `Kind ${id}`, categoryId: "1", url: `https://www.walmart.com/ip/${id}`, addToCartUrl: "",
    seller: null, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], description: "", ...over };
};
/** Every query and page gives new items; some of them are things the shopper said to avoid. */
const fakeWalmart = () => ({ calls: [], async search({ query, start = 1 }) {
  this.calls.push({ query, start });
  return { products: Array.from({ length: 8 }, (_, i) => product(i % 4 === 0 ? "gift headset" : "gift item", { categoryPath: `Gifts/${query}/Kind ${nextId}` })), cached: false };
} });

function chat(over = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const { answers, errors } = validateAnswers(questionnaire, { relationship: "Friend", age: 30, occasion: "Birthday", interests: ["Gaming/Accessories", "Fashion & accessories/Watches"],
    budget: 60, gift_type: "Either", delivery_zip: "94704", delivery_deadline: inDays(30), exclusions: "headsets", ...over });
  assert.deepEqual(errors, {});
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json) VALUES (?, ?)").run(userId, JSON.stringify(answers)).lastInsertRowid);
  const session = { id: sessionId, userId, recipientId: null, answers, useCard: true, freshMode: false };
  const walmart = fakeWalmart();
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: [], session, limits: { agentTurns: 8, walmartCallsPerRun: 12, runSeconds: 45 } });
  return { db, ctx, walmart, answers };
}
/** Checks every shown and reserve bundle against the rules. */
function assertBundlesFollowRules(rec, answers, size) {
  const shownItems = rec.bundles.flatMap(b => b.items.map(p => p.id));
  assert.equal(new Set(shownItems).size, shownItems.length, "no item in two shown bundles");
  const all = [...rec.bundles, ...rec.reserve.bundles];
  for (const b of all) {
    assert.ok(b.total <= answers.budget, `${b.title} fits the budget`);
    assert.ok(size ? b.items.length === size : b.items.length >= 2 && b.items.length <= 4, `${b.title} has the right number of items`);
    assert.ok(b.items.every(p => !/headset/i.test(p.name)), `${b.title} has nothing to avoid`);
    assert.ok(b.items.every(p => p.id !== rec.topPick.product.id), `${b.title} leaves out the top pick`);
    assert.ok(b.title && b.reason);
  }
  assert.equal(new Set(all.map(b => b.title)).size, all.length, "every bundle has its own title");
  const reserveItems = rec.reserve.bundles.flatMap(b => b.items.map(p => p.id));
  assert.ok(reserveItems.every(id => !shownItems.includes(id)), "reserve bundles use items not shown");
}

test("when the agent shows two bundles, the server fills the bundles side and the reserve to their targets by the rules", async () => {
  const { db, ctx, walmart, answers } = chat();
  const found = Array.from({ length: 12 }, (_, i) => product(i % 2 ? "Gaming controller" : "Analog watch"));
  // Step 34 round 2 (R6): a top pick under 40% of a $60 budget is sent back once to look higher; this test is about the
  // bundles, so its top pick uses the budget.
  found[0].price = 30;
  ctx.remember(found, true);
  const input = { top_pick: { item_id: found[0].id, headline: "For game nights", reason: "He games every weekend and this fits the budget well." },
    alternatives: found.slice(1, 4).map(p => ({ item_id: p.id, reason: "A good gaming pick." })),
    bundles: [{ title: "Game night", item_ids: [found[4].id, found[5].id, found[6].id], reason: "For game night." }, { title: "Watch set", item_ids: [found[7].id, found[8].id], reason: "Two watches." }] };
  const result = JSON.parse((await runTool(ctx, "present_recommendations", input)).content);
  assert.equal(result.shown, true);
  const rec = JSON.parse(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(ctx.session.id).payload_json);
  assert.deepEqual(bundleTargets(answers), { shown: 5, reserve: 4 });
  assert.equal(rec.bundles.length, 5, "top bundle plus four more");
  assert.equal(rec.reserve.bundles.length, 4, "four more kept for Refresh");
  assert.deepEqual(rec.bundles.slice(0, 2).map(b => b.title), ["Game night", "Watch set"], "the agent's bundles come first");
  assert.equal(rec.source, "agent", "no rule-based notice");
  assertBundlesFollowRules(rec, answers, null);
  assert.ok(walmart.calls.some(c => c.start > 1), "the next page filled what the chat had not found");
  assert.ok(rec.shown.includes(rec.bundles[4].items[0].id), "the set records the added items as shown");
});

test("for bundles of five or more items the target is three shown and two in reserve", async () => {
  const { db, ctx, answers } = chat({ gift_type: "Curated bundle", bundle_size: 5, budget: 200 });
  const found = Array.from({ length: 8 }, () => product("Craft kit"));
  // Step 34: a top bundle under 40% of the budget is sent back once; this test is about the targets, so its bundle uses the budget.
  for (const p of found.slice(3, 8)) p.price = 18;
  ctx.remember(found, true);
  const input = { top_pick: { item_id: found[0].id, headline: "For art days", reason: "She loves painting and this fits the budget well." },
    alternatives: found.slice(1, 3).map(p => ({ item_id: p.id, reason: "A good craft pick." })),
    bundles: [{ title: "Art box", item_ids: found.slice(3, 8).map(p => p.id), reason: "Five art things." }] };
  await runTool(ctx, "present_recommendations", input);
  const rec = JSON.parse(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(ctx.session.id).payload_json);
  assert.deepEqual(bundleTargets(answers), { shown: 3, reserve: 2 });
  assert.equal(rec.bundles.length, 3);
  assert.equal(rec.reserve.bundles.length, 2);
  assertBundlesFollowRules(rec, answers, 5);
});

test("a prepared story's bundles are filled to the targets from its recorded products, with no Claude call", async () => {
  const story = { id: "maya", day: "2026-12-05", answers: { ...research.stories.find(s => s.id === "maya").answers } };
  const recorded = Array.from({ length: 30 }, (_, i) => product(["Gaming mouse", "Streetwear hoodie", "Analog watch"][i % 3]));
  const run = { products: recorded.map(p => ({ product: p, detailed: true })),
    payload: { topPick: { product: recorded[0], headline: "x", reason: "A long enough reason for the pick." }, alternatives: [{ product: recorded[1], reason: "Good." }],
      bundles: [{ title: "Set one", reason: "x", items: [recorded[2], recorded[3]], total: recorded[2].price + recorded[3].price }],
      reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } };
  const walmart = fakeWalmart();
  const result = await topUpStoryRun(run, story, { walmart });
  assert.deepEqual(result.before, { shown: 1, reserve: 0 });
  assert.deepEqual(result.after, { shown: 5, reserve: 4 });
  assert.equal(run.payload.bundles.length, 5);
  assertBundlesFollowRules(run.payload, story.answers, null);
  const again = await topUpStoryRun(run, story, { walmart });
  assert.deepEqual(again.before, again.after, "running it again changes nothing");
});

test("data/upload keeps the team's rows, appends ours in their format, takes in test chats, and gives the same result twice", async () => {
  const teamDir = tmp("gc-team-"), out = tmp("gc-upload-");
  const team = new DatabaseSync(path.join(teamDir, "catalog.sqlite"));
  team.exec(`CREATE TABLE products (product_id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    was_price_cents INTEGER, rating REAL, review_count INTEGER, product_url TEXT NOT NULL, source TEXT, observed_at TEXT)`);
  team.prepare("INSERT INTO products VALUES ('100', 'Team watch', 'Gaming', 1999, NULL, 4.5, 10, 'https://www.walmart.com/ip/100', 'SerpApi Walmart Search', '2026-12-04 00:00:00 UTC')").run();
  team.close();
  fs.writeFileSync(path.join(teamDir, "story-photos.json"), JSON.stringify({ 100: "https://i5.walmartimages.com/team.jpg" }));
  fs.mkdirSync(path.join(teamDir, "research"));
  const header = "walmart_item_id,product_name,catalog_category_id,matched_trend_keyword_id,matched_trend_keyword,model_a_trend_score,trend_classification,questionnaire_mapping_status,match_strength,match_rationale,observation_window,source,catalog_observed_at";
  fs.writeFileSync(path.join(teamDir, "research", "product_trend_mapping.csv"), `${header}\r\n100,Team watch,Gaming,gaming_mouse,gaming mouse,55,stable,mapped,1.0,x,w,s,o\r\n`);

  const snapshotFile = path.join(tmp("gc-snap-"), "snapshot.sqlite");
  const snap = openSnapshotDb(snapshotFile), writer = snapshotWriter(snap, "2026-12-07 01:00:00 UTC");
  const item = (id, name, price = 12) => ({ itemId: Number(id), name, salePrice: price, stock: "Available", availableOnline: true, marketplace: false, largeImage: `https://i5.walmartimages.com/${id}.jpg` });
  for (const [id, name] of [["200", "Wired Gaming Mouse"], ["201", "Analog Watch for Men"], ["100", "Team watch"]]) writer.saveItem(item(id, name), { inTeamCatalog: id === "100" ? 1 : 0 });
  snap.prepare("INSERT INTO product_interests VALUES ('200', 'Gaming/Accessories', 1, 'gaming accessories')").run();
  snap.prepare("INSERT INTO example_products (example, product_id, role) VALUES ('maya', '200', 'top'), ('maya', '201', 'bundle'), ('maya', '100', 'alternative')").run();
  // A product that only came up in a local test chat.
  const appDb = openDb(":memory:");
  const uid = Number(appDb.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const sid = Number(appDb.prepare("INSERT INTO gift_sessions (user_id, brief_json) VALUES (?, '{}')").run(uid).lastInsertRowid);
  appDb.prepare("INSERT INTO session_products (session_id, item_id, product_json) VALUES (?, '300', ?)").run(sid, JSON.stringify({ id: "300", name: "Leather Journal", price: 15, url: "https://www.walmart.com/ip/300" }));
  const tests = await mergeTestProducts({ db: snap, writer, appDb, lookup: async ids => ids.map(id => item(id, "Leather Journal", 15)) });
  assert.deepEqual([tests.total, tests.newThisRun, tests.lookedUp], [1, 1, 1]);
  assert.equal((await mergeTestProducts({ db: snap, writer, appDb, lookup: async () => [] })).newThisRun, 0, "the second time nothing is new");
  snap.close();
  const supplementFile = path.join(tmp("gc-sup-"), "supplement.csv");
  fs.writeFileSync(supplementFile, `${header}\n200,Wired Gaming Mouse,,gaming_mouse,gaming mouse,55,stable,mapped,1.0,"Title contains every word of ""gaming mouse"".",w,Walmart I/O Affiliate API product title,o\n999,Not appended,,x,x,1,stable,mapped,1.0,x,w,s,o\n`);

  const build = () => buildUpload({ teamDir, snapshotFile, supplementFile, outDir: out, exampleInterests: { maya: ["Gaming/Accessories", "Fashion & accessories/Watches"] }, localAdditions: ["test"] });
  const first = build();
  const read = () => {
    const db = new DatabaseSync(path.join(out, "catalog", "catalog.sqlite"), { readOnly: true });
    const rows = db.prepare("SELECT * FROM products ORDER BY product_id").all().map(r => ({ ...r }));
    const columns = db.prepare("PRAGMA table_info(products)").all().map(c => c.name);
    db.close();
    return { rows, columns };
  };
  const { rows, columns } = read();
  assert.deepEqual(columns, ["product_id", "title", "category", "price_cents", "was_price_cents", "rating", "review_count", "product_url", "source", "observed_at"], "the team's table, unchanged");
  assert.deepEqual(rows.find(r => r.product_id === "100"), { product_id: "100", title: "Team watch", category: "Gaming", price_cents: 1999, was_price_cents: null, rating: 4.5, review_count: 10,
    product_url: "https://www.walmart.com/ip/100", source: "SerpApi Walmart Search", observed_at: "2026-12-04 00:00:00 UTC" }, "the team's row is untouched");
  assert.deepEqual(rows.map(r => r.product_id), ["100", "200", "201", "300"]);
  for (const r of rows.filter(x => x.product_id !== "100")) { assert.equal(r.source, UPLOAD_SOURCE); assert.equal(r.observed_at, "2026-12-07 01:00:00 UTC"); }
  assert.equal(rows.find(r => r.product_id === "200").category, "Gaming", "a searched interest maps to the team's category");
  assert.equal(rows.find(r => r.product_id === "201").category, "Fashion", "an interest the team lacks gets a new category");
  assert.equal(rows.find(r => r.product_id === "300").category, "Other");
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.added.find(a => a.product_id === "300").uses, [{ example: "tests", role: "test_chat" }]);
  const photos = JSON.parse(fs.readFileSync(path.join(out, "walmart-gift-concierge", "scripts", "story-photos.json"), "utf8"));
  assert.equal(photos["100"], "https://i5.walmartimages.com/team.jpg");
  assert.equal(photos["200"], "https://i5.walmartimages.com/200.jpg");
  const trends = fs.readFileSync(path.join(out, "walmart-gift-concierge", "research", "product_trend_mapping.csv"), "utf8");
  assert.ok(trends.startsWith(`${header}\r\n100,Team watch`), "the team's rows come first, as they were");
  assert.ok(trends.includes("\r\n200,Wired Gaming Mouse") && !trends.includes("999"), "our rows only for products added to the catalog");
  assert.equal(first.catalog.addedRows, 3);
  assert.ok(fs.readFileSync(path.join(out, "UPLOAD_NOTES.md"), "utf8").includes("Walmart I/O Affiliate API"));

  const second = build();
  assert.deepEqual(read().rows, rows, "running it again appends nothing new");
  assert.equal(second.catalog.rows, 4);
  assert.equal(second.trends.rows, first.trends.rows);
});

test("the card's picture and From line are saved and read back; old messages get their occasion's card; missing pictures are flagged", async () => {
  const webDir = tmp("gc-web-");
  fs.mkdirSync(path.join(webDir, "assets", "cards"), { recursive: true });
  fs.writeFileSync(path.join(webDir, "assets", "cards", "greeting-cards.json"), JSON.stringify({ cards: [
    { key: "birthday-warm", label: "Birthday, painted", kind: "occasion", occasion: "birthday", file: "birthday-warm.jpg" },
    { key: "general-animal-owl", label: "Owl", kind: "general", group: "Animals", file: "general-animal-owl.jpg" }] }));
  fs.writeFileSync(path.join(webDir, "assets", "cards", "birthday-warm.jpg"), "");
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research: { ...research, people: [] }, questionnaire, settings: { ...config, webDir }, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Card Tester" }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const call = async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
    const { greetingCards } = await call("/api/themes");
    assert.deepEqual(greetingCards.map(c => [c.key, c.picture]), [["birthday-warm", true], ["general-animal-owl", false]], "a card whose picture is missing is flagged so the page leaves it out");

    const userId = (await call("/api/me")).user.id;
    const sid = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify({ occasion: "Birthday" })).lastInsertRowid);
    // An old message, saved before cards had keys: it gets the occasion's card in the style it was saved with.
    db.prepare("INSERT INTO greeting_messages (session_id, occasion, style, body) VALUES (?, 'Birthday', 'minimal', 'Old words')").run(sid);
    let { session } = await call(`/api/sessions/${sid}`);
    assert.equal(session.greeting.card, "birthday-minimal");
    assert.equal(session.greeting.from, null, "no From saved yet: the page fills in its own");

    await call(`/api/sessions/${sid}/greeting`, { text: "Happy birthday, {name}!", cardKey: "birthday-warm", from: "  Love from your   mom  ", occasion: "Birthday" });
    ({ session } = await call(`/api/sessions/${sid}`));
    assert.equal(session.greeting.card, "birthday-warm");
    assert.equal(session.greeting.from, "Love from your mom");
    await call(`/api/sessions/${sid}/greeting`, { text: "Hi", cardKey: "not-a-card", from: "", occasion: "Birthday", style: "minimal" });
    ({ session } = await call(`/api/sessions/${sid}`));
    assert.equal(session.greeting.card, "birthday-minimal", "an unknown card falls back to the occasion's");
    assert.equal(session.greeting.from, "", "an emptied From line stays empty");
  } finally { server.close(); }
});

test("an added row's category comes from the product before the chat: sneakers found in a gaming chat are Fashion", () => {
  const teamDir = tmp("gc-team2-"), out = tmp("gc-upload2-");
  const team = new DatabaseSync(path.join(teamDir, "catalog.sqlite"));
  team.exec(`CREATE TABLE products (product_id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    was_price_cents INTEGER, rating REAL, review_count INTEGER, product_url TEXT NOT NULL, source TEXT, observed_at TEXT)`);
  team.close();
  fs.writeFileSync(path.join(teamDir, "story-photos.json"), "{}");
  fs.mkdirSync(path.join(teamDir, "research"));
  fs.writeFileSync(path.join(teamDir, "research", "product_trend_mapping.csv"), "walmart_item_id,product_name\r\n");
  const snapshotFile = path.join(tmp("gc-snap2-"), "snapshot.sqlite");
  const snap = openSnapshotDb(snapshotFile), writer = snapshotWriter(snap, "2026-12-07 02:00:00 UTC");
  const item = (id, name, categoryPath) => ({ itemId: Number(id), name, salePrice: 20, stock: "Available", availableOnline: true, categoryPath: `Home Page/${categoryPath}` });
  writer.saveItem(item("10137900718", "No Boundaries Men's Clinton Slip On Casual Sneakers", "Clothing/Shoes/Mens Shoes/Mens Sneakers"));
  writer.saveItem(item("401", "Logitech G305 Lightspeed Wireless Gaming Mouse", "Electronics/Computers, Laptops and Tablets/PC Gaming/PC Gaming Mice"));
  writer.saveItem(item("402", "Holiday Gift Set for Him", "Seasonal/Gift Sets"));
  writer.saveItem(item("403", "onn Gaming Desk Pad with LED Lighting", "Office Supplies/School Supplies"));
  writer.saveItem(item("404", "Fashion Spike Bracelet", "Jewelry/Womens Jewelry/Womens Bracelets"));
  // All three came up in a chat about gaming, and two were tied to the gaming search.
  snap.prepare("INSERT INTO product_interests VALUES ('10137900718', 'Gaming/Accessories', 3, 'gaming accessories'), ('401', 'Gaming/Accessories', 1, 'gaming accessories')").run();
  snap.prepare("INSERT INTO example_products (example, product_id, role, detail) VALUES ('tests', '10137900718', 'test_chat', 'Gaming/Accessories'), ('tests', '401', 'test_chat', 'Gaming/Accessories'), ('tests', '402', 'test_chat', 'Gaming/Accessories'), ('tests', '403', 'test_chat', 'Gaming/Accessories'), ('tests', '404', 'test_chat', 'Fashion & accessories/Streetwear')").run();
  snap.close();
  buildUpload({ teamDir, snapshotFile, supplementFile: path.join(out, "none.csv"), outDir: out });
  const db = new DatabaseSync(path.join(out, "catalog", "catalog.sqlite"), { readOnly: true });
  const category = id => db.prepare("SELECT category FROM products WHERE product_id = ?").get(id).category;
  assert.equal(category("10137900718"), "Fashion", "the shoe's own Walmart path wins over the gaming chat");
  assert.equal(category("401"), "Gaming", "the gaming mouse agrees with its search");
  assert.equal(category("402"), "Gaming", "a path that says little falls back to the chat's interest");
  assert.equal(category("403"), "Gaming", "a title that names the chat's interest beats a path that files it elsewhere");
  assert.equal(category("404"), "Jewelry", "'Fashion' in a jewelry title does not make it clothing");
  db.close();
  assert.ok(fs.readFileSync(path.join(out, "UPLOAD_NOTES.md"), "utf8").includes("| Clothing, Shoes | Fashion |"), "the notes list the path mapping");
});
