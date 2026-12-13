// Step 17: the Trending flag. A product is flagged only when it maps to a trend keyword (the team's table or the
// keyword in its title, whole words, plural s optional), the keyword is rising, and the observation is current for the
// chat's shopping day. The flag reaches the page with the picks and the product details; ranking does not change.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp, storyRunsFromFile } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)), { trendSupplement: config.trendSupplementFile });

const product = (id, name) => ({ id: String(id), name, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
// Maya's story shops on 2026-12-05. The names are chosen to try each rule.
const items = [
  product(1, "Wireless Gaming Headsets with Mic"),      // title, plural of "gaming headset"
  product(2, "Plain Mouse Pad"),                         // only in the mapping table of "unicorn toys"
  product(3, "Blanketing Machine Cover"),                // "blanket" inside a longer word: no
  product(4, "Sherpa Cozy Blanket, Grey"),               // "cozy blanket" whole words
  product(5, "Gaming Mouse RGB"),                        // "gaming mouse" is stable, but (step 35) measured in the team's rising Gaming row: yes
  product(6, "Old Trend Candle"),                        // its keyword's observation has expired: no
  product(7, "Gaming Headset and Cozy Blanket Bundle")   // two keywords: the higher score wins
];
const run = { recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [], products: items.map(p => ({ product: p, detailed: true })),
  payload: { topPick: { product: items[0], headline: "Top", reason: "A long enough reason for this pick." }, alternatives: items.slice(1, 6).map(p => ({ product: p, reason: "Good." })),
    bundles: [{ title: "Set", reason: "Fine.", items: [items[6], items[3]], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } };
const trend = (topic, direction, score, windowEnd, itemIds = []) => ({ topic, direction, score, growthPct: 40, window_end: windowEnd, interests: ["Gaming"], walmart: itemIds.length ? { item_ids: itemIds } : null });
const table = [trend("gaming headset", "rising", 60, "2026-11-22"), trend("unicorn toys", "rising", 73, "2026-11-22", ["2"]), trend("cozy blanket", "rising", 55, "2026-11-22"),
  trend("blanket", "rising", 50, "2026-11-22"), trend("gaming mouse", "stable", 56, "2026-11-22"), trend("candle", "rising", 70, "2026-09-01")];

async function serve({ trendTable = table, storyRuns = () => ({ maya: run }) } = {}) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false, reviews: async () => ({}) }, client: null, momentum: {}, research, questionnaire, settings: config, trendTable, storyRuns,
    snapshot: { product: () => null }, today: () => "2026-12-08" });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Trend Reader" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  return { db, server, call };
}
// Step 43: the team's TikTok and Instagram samples ride along on a flag whose keyword was sampled (step43.test.mjs checks them); these tests compare the rest.
const plain = f => { if (!f) return f; const { social, ...rest } = f; return rest; };
const flags = rec => Object.fromEntries([rec.topPick.product, ...rec.alternatives.map(a => a.product), ...rec.bundles.flatMap(b => b.items)].map(p => [p.id, p.trending?.topic ?? null]));

test("each rule counts: table or title, whole words, plural s, rising only, current only, the highest score", async () => {
  const { server, call } = await serve();
  try {
    const maya = (await call("/api/sessions")).sessions.find(s => s.story?.id === "maya");
    const { session } = await call(`/api/sessions/${maya.id}`);
    assert.deepEqual(flags(session.recommendations), { 1: "gaming headset", 2: "unicorn toys", 3: null, 4: "cozy blanket", 5: "gaming mouse", 6: null, 7: "gaming headset" });
    assert.equal(session.recommendations.alternatives[3].product.trending.own, "stable", "step 35: a category keyword, no percentage");
    assert.deepEqual(plain(session.recommendations.topPick.product.trending), { topic: "gaming headset", growthPct: 40, windowEnd: "2026-11-22" });
    // Ranking is untouched: the same order as stored.
    assert.deepEqual(session.recommendations.alternatives.map(a => a.product.id), ["2", "3", "4", "5", "6"]);
    // The product details carry it too.
    assert.equal((await call(`/api/sessions/${maya.id}/items/4`)).product.trending.topic, "cozy blanket");
    // Nothing is stored.
    const stored = JSON.stringify(await call(`/api/sessions/${maya.id}/recommendations/1`));
    assert.ok(stored.includes("trending"), "the older version view is flagged as well");
  } finally { server.close(); }
});

test("an observation four weeks past its window flags nothing", async () => {
  const late = { ...run };
  const { server, call, db } = await serve({ storyRuns: () => ({ maya: late }) });
  try {
    const maya = (await call("/api/sessions")).sessions.find(s => s.story?.id === "maya");
    const row = db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(maya.id);
    db.prepare("UPDATE gift_sessions SET brief_json = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(row.brief_json), shopping_day: "2027-03-01" }), maya.id);
    const { session } = await call(`/api/sessions/${maya.id}`);
    assert.ok(Object.values(flags(session.recommendations)).every(v => v === null));
  } finally { server.close(); }
});

// The prepared runs are built from our picks since step 33 (curated): each story shows exactly the flags pinned in its
// run, and none is without one. A recorded (not curated) run keeps the step 17 rule: Maya none, Michael at least one, David none.
test("with the team's data: curated stories show their pinned flags, each at least one (recorded runs: Maya none, Michael at least one, David none)", { skip: !fs.existsSync(config.storyRunsFile) && "no prepared story runs here" }, async () => {
  const runs = storyRunsFromFile(config.storyRunsFile);
  const { server, call } = await serve({ trendTable: research.trends, storyRuns: runs });
  try {
    const sessions = (await call("/api/sessions")).sessions;
    const count = {};
    for (const id of ["maya", "michael", "david"]) {
      const { session } = await call(`/api/sessions/${sessions.find(s => s.story?.id === id).id}`);
      const shown = flags(session.recommendations);
      count[id] = Object.values(shown).filter(Boolean).length;
      const run = runs()?.[id];
      if (run?.curated) {
        const pinned = Object.fromEntries(Object.keys(shown).map(pid => [pid, run.products.find(e => String(e.product.id) === pid)?.trending?.topic ?? null]));
        assert.deepEqual(shown, pinned, `${id}: the flags are the run's pins`);
        assert.ok(count[id] >= 1, `${id}: at least one Trending pick`);
      }
    }
    if (!runs()?.maya?.curated) assert.equal(count.maya, 0);
    if (!runs()?.michael?.curated) assert.ok(count.michael >= 1, `Michael: ${count.michael}`);
    if (!runs()?.david?.curated) assert.equal(count.david, 0);
  } finally { server.close(); }
});
