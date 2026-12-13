import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { fetchTeamData, syncResearch } from "../scripts/data/team.mjs";
import { linkProducts, titleNamesKeyword, trendKeywords } from "../scripts/data/trends.mjs";
import { mergeExampleProducts, openSnapshotDb, snapshotWriter } from "../scripts/data/snapshot.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("the team's files are read from the repository's refs into data/team with a manifest", () => {
  const repo = tmp("gc-repo-");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString();
  git("init", "-q");
  git("config", "user.email", "test@example.com"); git("config", "user.name", "Test");
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
  put("catalog/catalog.sqlite", "SQLITE-BYTES");
  git("add", "-A"); git("commit", "-q", "-m", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  put("walmart-gift-concierge/research/trend_scores.csv", "keyword_id\nnew\n");
  put("notes/extra-analysis.ipynb", "{}");
  git("add", "-A"); git("commit", "-q", "-m", "pr");
  git("update-ref", "refs/remotes/origin/pr/2", "HEAD");
  const prCommit = git("rev-parse", "HEAD").trim();

  const outDir = tmp("gc-team-");
  const files = [{ ref: "main", path: "catalog/catalog.sqlite", as: "catalog.sqlite" },
    { ref: "pr/2", path: "walmart-gift-concierge/research/trend_scores.csv", as: "research/trend_scores.csv", research: true }];
  const manifest = fetchTeamData({ repo, outDir, files, fetch: false });
  assert.equal(fs.readFileSync(path.join(outDir, "catalog.sqlite"), "utf8"), "SQLITE-BYTES");
  assert.equal(fs.readFileSync(path.join(outDir, "research/trend_scores.csv"), "utf8"), "keyword_id\nnew\n");
  const written = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  assert.deepEqual(written.files.map(f => [f.file, f.ref, f.bytes]), [["catalog.sqlite", "origin/main", 12], ["research/trend_scores.csv", "origin/pr/2", 15]]);
  assert.equal(written.files[1].commit, prCommit);
  assert.ok(written.files.every(f => f.fetchedAt && f.sha256));
  assert.deepEqual(manifest.unlisted.map(u => u.file), ["notes/extra-analysis.ipynb"], "a data file nobody listed is reported, not used");

  const researchDir = tmp("gc-research-");
  fs.writeFileSync(path.join(researchDir, "trend_scores.csv"), "keyword_id\nold\n");
  assert.deepEqual(syncResearch({ outDir, researchDir, files }), ["trend_scores.csv"]);
  assert.deepEqual(syncResearch({ outDir, researchDir, files }), [], "the same file again changes nothing");
});

test("a product is linked to a trend only when its title has every word, and only for valid, approved keywords", () => {
  const trends = [
    { keyword_id: "gaming_headset", search_term: "gaming headset", quality_status: "valid", trend_score: "60.9", classification: "rising", observation_window: "2026-11-01..2026-11-22" },
    { keyword_id: "smart_watch", search_term: "smart watch", quality_status: "invalid", trend_score: "40", classification: "stable", observation_window: "x" },
    { keyword_id: "bath_bombs", search_term: "bath bombs", quality_status: "valid", trend_score: "55", classification: "stable", observation_window: "x" }
  ];
  const mapping = [
    { keyword_id: "gaming_headset", main_interest: "Gaming", specific_interest: "Accessories", mapping_status: "mapped" },
    { keyword_id: "smart_watch", main_interest: "Technology", specific_interest: "Smart devices", mapping_status: "mapped" },
    { keyword_id: "bath_bombs", main_interest: "Beauty & self-care", specific_interest: "", mapping_status: "review" }
  ];
  const keywords = trendKeywords(trends, mapping);
  assert.deepEqual(keywords.map(k => k.id), ["gaming_headset"], "invalid keywords and unapproved mappings are left out");
  assert.equal(titleNamesKeyword("Turtle Beach Recon Wired Gaming Headset, Black", "gaming headset"), true);
  assert.equal(titleNamesKeyword("Logitech Wireless Gaming Mouse", "gaming headset"), false, "one word is not enough");
  assert.equal(titleNamesKeyword("Stereo Gaming Headsets for PS5", "gaming headset"), true, "a plain plural counts");
  const rows = linkProducts([
    { id: "1", title: "Wired Gaming Headset", category: "Audio" }, { id: "2", title: "Gaming Mouse" }, { id: "3", title: "Smart Watch for Men" },
    { id: "4", title: "Lavender Bath Bombs Gift Set" }, { id: "5", title: "Gaming Headset Pro" }
  ], keywords, { teamLinks: new Set(["5|gaming_headset"]) });
  assert.deepEqual(rows.map(r => r.walmart_item_id), ["1"], "already linked by the team: not repeated");
  assert.equal(rows[0].match_strength, "1.0");
  assert.equal(rows[0].questionnaire_mapping_status, "mapped");
  assert.match(rows[0].source, /Walmart I\/O Affiliate API/);
});

test("every product a prepared story or demo person uses goes into the snapshot, with its place recorded", async () => {
  const db = openSnapshotDb(path.join(tmp("gc-snap-"), "snapshot.sqlite"));
  const writer = snapshotWriter(db, "2026-12-07 00:00:00 UTC");
  const product = id => ({ id: String(id), name: `Product ${id}`, price: 10, rating: 4.5, reviews: 10, url: `https://www.walmart.com/ip/${id}`, image: null, thumbnail: null });
  const apiItem = id => ({ itemId: Number(id), name: `Product ${id} from the API`, salePrice: 12, stock: "Available", availableOnline: true, marketplace: false });
  const runs = { maya: { payload: {
    topPick: { product: product(1) }, alternatives: [{ product: product(2) }, { product: product(3) }],
    bundles: [{ title: "Set", items: [product(4), product(5)] }],
    reserve: { singles: [{ product: product(6) }], bundles: [{ title: "Later", items: [product(7), product(8)] }] } },
    products: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id => ({ product: product(id) })) } };
  const people = [{ id: "alex", gifts: [{ itemId: "10", label: "Analog watch" }] }];
  // The API no longer has item 3: it goes in as recorded, not for sale.
  const lookup = async ids => ids.filter(id => id !== "3").map(apiItem);
  const stats = await mergeExampleProducts({ db, writer, runs, people, lookup });
  assert.equal(stats.products, 10);
  assert.equal(stats.fromApi, 9);
  assert.equal(stats.fromRecord, 1);
  assert.deepEqual(stats.missing, []);
  const roles = Object.fromEntries(db.prepare("SELECT product_id, group_concat(role) AS roles FROM example_products GROUP BY product_id").all().map(r => [r.product_id, r.roles]));
  assert.deepEqual(roles, { 1: "top", 2: "alternative", 3: "alternative", 4: "bundle", 5: "bundle", 6: "reserve", 7: "reserve_bundle", 8: "reserve_bundle", 9: "found", 10: "gift_history" });
  assert.equal(db.prepare("SELECT example FROM example_products WHERE product_id = '10'").get().example, "alex");
  assert.equal(db.prepare("SELECT title, available FROM products WHERE product_id = '1'").get().title, "Product 1 from the API");
  assert.equal(db.prepare("SELECT available FROM products WHERE product_id = '3'").get().available, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products").get().n, 10);
});

/** The app on a free port; sign in returns a caller for that account. */
async function serve({ storyRuns } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: config, ...(storyRuns ? { storyRuns } : {}),
    snapshot: { product: id => (id === "19975213135" ? { id, title: "SKMEI Analog Watch", price: 22.99, image: "https://i5.walmartimages.com/w.jpg", url: `https://www.walmart.com/ip/${id}` } : null) } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async (url, { method = "GET", body } = {}) => {
      const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
  };
  return { db, server, signIn };
}

test("a new account gets the demo recipient once; deleting it is final; an existing namesake is not doubled", async () => {
  const { db, server, signIn } = await serve();
  try {
    let call = await signIn("Jordan");
    let { recipients } = await call("/api/recipients");
    assert.deepEqual(recipients.map(r => r.name), ["Alex"]);
    const alex = recipients[0];
    assert.equal(alex.demo, true);
    assert.equal(alex.cardStyle, "movie-robot");
    assert.ok(alex.entries.some(e => e.section === "dislikes" && e.value === "Headsets"));
    assert.deepEqual(alex.gifts.map(g => [g.title, g.price]), [["SKMEI Analog Watch", 22.99]], "the gift's name and price come from the snapshot");
    call = await signIn("Jordan");
    assert.equal((await call("/api/recipients")).recipients.length, 1, "signing in again adds nothing");
    await call(`/api/recipients/${alex.id}`, { method: "DELETE" });
    call = await signIn("Jordan");
    await call("/api/me");
    assert.equal((await call("/api/recipients")).recipients.length, 0, "deleted stays deleted");

    // An account that already has an Alex of its own, from before the demo existed.
    const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Casey')").run().lastInsertRowid);
    db.prepare("INSERT INTO recipients (user_id, name, has_card) VALUES (?, 'alex', 1)").run(userId);
    call = await signIn("Casey");
    assert.equal((await call("/api/recipients")).recipients.length, 1);
    // Without the snapshot the gift still shows by its own name.
    const bare = await serve();
    try {
      bare.db.exec("SELECT 1");
      const c = await bare.signIn("Robin");
      const r = (await c("/api/recipients")).recipients[0];
      assert.ok(r.gifts[0].title);
    } finally { bare.server.close(); }
  } finally { server.close(); }
});

test("a new account gets the three prepared stories as finished chats, once; without prepared data it gets none", async () => {
  const product = (id, name = `Item ${id}`) => ({ id: String(id), name, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
    url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
  const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
    products: [1, 2, 3, 4, 5].map(i => ({ product: product(n * 10 + i), detailed: true })),
    payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
      bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }],
      reserve: { singles: [{ product: product(n * 10 + 5), reason: "Later." }], bundles: [] }, shown: [], source: "agent", open: null, followUp: null } });
  const { server, signIn } = await serve({ storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }) });
  try {
    let call = await signIn("Quinn");
    let { sessions } = await call("/api/sessions");
    assert.equal(sessions.length, 3);
    assert.ok(sessions.every(s => s.demo && s.status === "ready"));
    assert.deepEqual(sessions.map(s => s.story.shopper).sort(), ["David", "Maya", "Michael"]);
    assert.deepEqual((await call("/api/recipients")).recipients.map(r => r.name), ["Alex", "Jordan", "Lily", "Mom"], "each story chat comes with its recipient's card, in the stories' order");
    const maya = sessions.find(s => s.story.shopper === "Maya");
    const { session } = await call(`/api/sessions/${maya.id}`);
    assert.equal(session.recommendations.topPick.product.id, "11");
    const fresh = await call(`/api/sessions/${maya.id}/refresh`, { method: "POST", body: { side: "single" } });
    assert.equal(fresh.refreshed, true);
    for (const s of sessions) await call(`/api/sessions/${s.id}`, { method: "DELETE" });
    call = await signIn("Quinn");
    await call("/api/me");
    assert.equal((await call("/api/sessions")).sessions.length, 0, "deleted chats do not come back");
  } finally { server.close(); }

  const bare = await serve({ storyRuns: () => null });
  try {
    const call = await bare.signIn("Riley");
    assert.equal((await call("/api/sessions")).sessions.length, 0, "no prepared data: no chats");
    assert.equal((await call("/api/recipients")).recipients.length, 1, "but the demo recipient still comes");
  } finally { bare.server.close(); }
});
