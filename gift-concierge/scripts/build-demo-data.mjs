// Gets everything the home page's examples need into one local data set, and prints a summary.
//
//   npm run data                                     every step below except stories
//   npm run data -- --record-stories                 also re-records the three stories with the live agent (3 runs)
//   node scripts/build-demo-data.mjs --step team     one step only: team | snapshot | stories | bundles | merge | trends | upload | summary
//
// 1. team      the team's files from GitHub (main and pull-request heads, via git) into data/team/, with a manifest;
//              their research CSVs replace research/ only when GitHub has a different version
// 2. snapshot  data/snapshot.sqlite from the Walmart API: the team's catalog again, one search per interest, and extra
//              searches per example
// 3. stories   only with --record-stories (or --step stories): scripts/build-story-data.mjs
// 4. bundles   fills each prepared story up to the bundle targets by the server's rules (no Claude), into story-runs.json
// 5. merge     every product the examples use, and every product from local test chats ("tests"), into the snapshot
// 6. trends    links new snapshot products to the team's trend keywords by their rule; data/product_trend_mapping_supplement.csv
// 7. upload    data/upload/: the team's files with our supplement merged in, laid out like the repository (not uploaded)
// 8. summary   one line per example, the bundles per story, the upload files' rows
// Everything it writes under data/ stays out of git: it holds Walmart API data, which the API terms do not allow passing on.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config, loadQuestionnaire, ROOT } from "../server/config.mjs";
import { openDb, parse } from "../server/db.mjs";
import { createWalmart } from "../server/walmart.mjs";
import { giftGuide, loadResearch } from "../server/research.mjs";
import { deliveryPlan } from "../server/delivery.mjs";
import { fetchTeamData, syncResearch } from "./data/team.mjs";
import { apiCaller, exampleRoles, mergeExampleProducts, mergeTestProducts, openSnapshotDb, refreshTeamCatalog, searchForExamples, searchInterests, snapshotWriter } from "./data/snapshot.mjs";
import { topUpStoryRun } from "./data/bundles.mjs";
import { buildUpload } from "./data/upload.mjs";
import { linkProducts, readTeamTrends, trendKeywords, writeCsv } from "./data/trends.mjs";

const args = process.argv.slice(2);
const only = args.includes("--step") ? args[args.indexOf("--step") + 1] : null;
const recordStories = args.includes("--record-stories") || only === "stories";
// "--step snapshot" also folds in the examples' products, as scripts/build-snapshot.mjs always has.
const wants = step => only ? only === step || (only === "snapshot" && step === "merge") : step !== "stories" || recordStories;
const researchDir = path.join(ROOT, "research");
const observedAt = new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC";
const notes = [];

const loadRuns = () => parse(fs.existsSync(config.storyRunsFile) ? fs.readFileSync(config.storyRunsFile, "utf8") : null, {}).stories ?? {};
const research = () => loadResearch(researchDir, { trendSupplement: config.trendSupplementFile });
/** Each example's brief: the stories as written, and the demo people with what a chat for them would know. */
function examples() {
  const r = research();
  return [
    ...r.stories.map(s => ({ id: s.id, kind: "story", answers: { ...s.answers, shopping_day: s.day } })),
    ...r.people.map(p => ({ id: p.id, kind: "person", answers: { ...p.brief, age: p.age, gender: p.gender, budget: p.searchBudget ?? 50, delivery_deadline: "Flexible",
      exclusions: (p.entries ?? []).filter(e => e.section === "dislikes").map(e => e.value).join(", ") } }))
  ];
}

let walmart = null, caller = null;
function api() {
  if (!walmart) {
    walmart = createWalmart({ db: openDb(config.dbFile), ...config.walmart });  // the API cache and the daily call count live in the app's database
    if (!walmart.configured) { console.error("The Walmart API is not configured. Fill in WALMART_* in .env first."); process.exit(1); }
    caller = apiCaller(walmart);
  }
  return caller;
}
const lookup = ids => api().call("lookup", "items", { ids: ids.join(",") }).then(data => data?.items ?? []);

// ---- 1. team data from GitHub
if (wants("team")) {
  console.log("1. Team data from GitHub…");
  const manifest = fetchTeamData({ repo: path.join(ROOT, ".."), outDir: config.teamDir });
  for (const f of manifest.files) console.log(`   ${f.file.padEnd(40)} ${f.ref.padEnd(14)} ${f.commit.slice(0, 7)}  ${f.bytes.toLocaleString("en-US")} bytes`);
  const changed = syncResearch({ outDir: config.teamDir, researchDir });
  notes.push(changed.length ? `research/ updated from GitHub: ${changed.join(", ")}` : "research/ CSVs already match GitHub");
  if (manifest.unlisted.length) notes.push(`Data files on GitHub not used (check whether they matter): ${manifest.unlisted.map(u => `${u.file} [${u.refs.join(", ")}]`).join("; ")}`);
}

// ---- 2. the Walmart snapshot
const snapshotDb = openSnapshotDb(config.snapshotFile);
const writer = snapshotWriter(snapshotDb, observedAt);
if (wants("snapshot")) {
  console.log("2. Walmart snapshot…");
  const catalogFile = fs.existsSync(path.join(config.teamDir, "catalog.sqlite")) ? path.join(config.teamDir, "catalog.sqlite") : path.join(ROOT, "..", "catalog", "catalog.sqlite");
  const team = new DatabaseSync(catalogFile, { readOnly: true });
  const teamRows = team.prepare("SELECT * FROM products ORDER BY product_id").all();
  team.close();
  const photos = parse(fs.existsSync(path.join(config.teamDir, "story-photos.json")) ? fs.readFileSync(path.join(config.teamDir, "story-photos.json"), "utf8") : null, {});
  const { gone } = await refreshTeamCatalog({ db: snapshotDb, writer, call: api().call, teamRows, photos, observedOn: observedAt.slice(0, 10) });
  if (gone.length) notes.push(`Team catalog items the API no longer returns (kept as not for sale): ${gone.join(", ")}`);
  await searchInterests({ db: snapshotDb, writer, call: api().call, questionnaire: loadQuestionnaire() });
  console.log("   Extra searches per example:");
  await searchForExamples({ db: snapshotDb, writer, call: api().call, examples: examples() });
}

// ---- 3. stories, only when asked: three live agent runs
if (wants("stories")) {
  console.log("3. Recording the stories with the live agent…");
  const run = spawnSync(process.execPath, [path.join(ROOT, "scripts", "build-story-data.mjs")], { stdio: "inherit" });
  if (run.status !== 0) notes.push("Recording the stories failed; the earlier story data is unchanged.");
} else if (!only) notes.push("Stories not re-recorded (add --record-stories to run the three live agent runs).");

// ---- 4. bundles for the prepared stories, by the rules, no Claude
const bundleCounts = {};
if (wants("bundles") && fs.existsSync(config.storyRunsFile)) {
  console.log("4. Bundles for the prepared stories…");
  const file = JSON.parse(fs.readFileSync(config.storyRunsFile, "utf8"));
  for (const story of research().stories) {
    const run = file.stories?.[story.id];
    if (!run) continue;
    const result = await topUpStoryRun(run, story, { walmart: { search: args => { api(); return walmart.search(args); } } });
    bundleCounts[story.id] = result;
    console.log(`   ${story.id.padEnd(8)} agent's ${result.agentOnly.shown} shown + ${result.agentOnly.reserve} kept; now shown ${result.after.shown} (target ${result.targets.shown}), kept ${result.after.reserve} (target ${result.targets.reserve})${result.productsAdded ? `, ${result.productsAdded} products from the next page` : ""}`);
    if (result.short.shown || result.short.reserve) notes.push(`${story.id}: the variety rules left too few items for ${[result.short.shown && `${result.short.shown} shown`, result.short.reserve && `${result.short.reserve} kept`].filter(Boolean).join(" and ")} bundle${result.short.shown + result.short.reserve === 1 ? "" : "s"}; the story shows fewer rather than break them.`);
  }
  fs.writeFileSync(config.storyRunsFile, JSON.stringify(file, null, 1));
}

// ---- 5. every product the examples and the test chats use
const testCounts = {};
if (wants("merge")) {
  const merged = await mergeExampleProducts({ db: snapshotDb, writer, runs: loadRuns(), people: research().people, lookup });
  console.log(`5. Example products folded in: ${merged.products} (${merged.fromApi} from the API, ${merged.fromRecord} as recorded)${merged.missing.length ? `; missing: ${merged.missing.join(", ")}` : ""}`);
  Object.assign(testCounts, await mergeTestProducts({ db: snapshotDb, writer, appDb: openDb(config.dbFile), lookup }));
  console.log(`   Products from local test chats: ${testCounts.total} (${testCounts.newThisRun} new this run, ${testCounts.lookedUp} looked up)`);
}

// ---- 6. trend links
function linkTrends() {
  const team = readTeamTrends(researchDir);
  const keywords = trendKeywords(team.trends, team.mapping);
  const teamLinks = new Set(team.productMapping.map(r => `${r.walmart_item_id}|${r.matched_trend_keyword_id}`));
  // Only products the team's catalog does not have: the team's own mapping already covers theirs.
  const products = snapshotDb.prepare("SELECT product_id AS id, title, category, observed_at AS observedAt FROM products WHERE in_team_catalog = 0").all();
  const rows = linkProducts(products, keywords, { teamLinks });
  writeCsv(config.trendSupplementFile, rows);
  snapshotDb.exec("DELETE FROM product_trends");
  const insert = snapshotDb.prepare("INSERT OR IGNORE INTO product_trends (product_id, keyword_id, keyword, mapping_status, strength, origin) VALUES (?, ?, ?, ?, ?, ?)");
  for (const r of team.productMapping) insert.run(r.walmart_item_id, r.matched_trend_keyword_id, r.matched_trend_keyword, r.questionnaire_mapping_status, Number(r.match_strength), "team");
  for (const r of rows) insert.run(r.walmart_item_id, r.matched_trend_keyword_id, r.matched_trend_keyword, r.questionnaire_mapping_status, 1, "supplement");
  console.log(`6. Trend links: ${keywords.length} usable keywords; ${rows.length} new links for ${new Set(rows.map(r => r.walmart_item_id)).size} products (${path.relative(ROOT, config.trendSupplementFile)}).`);
}
if (wants("trends")) linkTrends();

// ---- 7. data/upload/
let upload = null;
if (wants("upload")) {
  const r = research();
  const teamManifest = parse(fs.existsSync(path.join(config.teamDir, "manifest.json")) ? fs.readFileSync(path.join(config.teamDir, "manifest.json"), "utf8") : null, null);
  upload = buildUpload({ teamDir: config.teamDir, snapshotFile: config.snapshotFile, supplementFile: config.trendSupplementFile, outDir: path.join(ROOT, "data", "upload"), teamManifest,
    exampleInterests: Object.fromEntries([...r.stories.map(st => [st.id, st.answers.interests ?? []]), ...r.people.map(p => [p.id, p.brief?.interests ?? []])]),
    localAdditions: ["Maya's story: exclusions \"no headsets, he has too many\" (not in the team's stories.mjs).", "David's story: his mom's age, 58 (not in the team's stories.mjs)."] });
  console.log(`7. data/upload/: catalog ${upload.catalog.teamRows} + ${upload.catalog.addedRows} rows, story photos ${upload.photos.teamEntries} + ${upload.photos.addedEntries}, trend mapping ${upload.trends.teamRows} + ${upload.trends.addedRows} rows${upload.skipped.length ? ` (${upload.skipped.length} left out: no price or link)` : ""}.`);
}

// ---- 8. summary
if (!only || only === "summary") {
  const r = research(), runs = loadRuns(), roles = exampleRoles(runs, r.people);
  const inSnapshot = snapshotDb.prepare("SELECT in_team_catalog, available FROM products WHERE product_id = ?");
  const linked = snapshotDb.prepare("SELECT 1 FROM product_trends WHERE product_id = ? AND strength = 1 LIMIT 1");
  const searched = snapshotDb.prepare("SELECT COUNT(*) AS n, SUM(arrives_in_time) AS ok, SUM(avoided IS NOT NULL) AS avoid FROM example_products WHERE example = ? AND role = 'search'");
  const lines = examples().map(ex => {
    const shownRoles = ex.kind === "story" ? ["top", "alternative", "bundle"] : ["gift_history"];
    const shown = [...new Set(roles.filter(x => x.example === ex.id && shownRoles.includes(x.role)).map(x => x.id))];
    const used = [...new Set(roles.filter(x => x.example === ex.id).map(x => x.id))];
    const rows = shown.map(id => inSnapshot.get(id));
    const plan = deliveryPlan(ex.answers), s = searched.get(ex.id);
    return { example: ex.id, shown: shown.length, inSnapshot: `${rows.filter(Boolean).length}/${shown.length}`, allUsedInSnapshot: `${used.filter(id => inSnapshot.get(id)).length}/${used.length}`,
      fromTeam: rows.filter(x => x?.in_team_catalog).length, trendLinked: shown.filter(id => linked.get(id)).length,
      guide: giftGuide(r, { age: ex.answers.age, interests: ex.answers.interests ?? [] }).length,
      timing: plan.daysLeft == null ? plan.urgency : `${plan.urgency} (${plan.daysLeft} days)`, extraSearched: `${s.n} (${s.ok ?? 0} in time, ${s.avoid ?? 0} to avoid)` };
  });
  const totals = snapshotDb.prepare("SELECT COUNT(*) AS products, SUM(available) AS available, SUM(in_team_catalog) AS team FROM products").get();
  const trendTotals = snapshotDb.prepare("SELECT origin, COUNT(*) AS n FROM product_trends GROUP BY origin").all().map(t => `${t.n} ${t.origin}`).join(", ");
  console.log("\nSummary");
  console.table(lines);
  console.table(r.stories.filter(st => runs[st.id]).map(st => ({ story: st.id, bundlesShown: runs[st.id].payload.bundles?.length ?? 0, reserveBundles: runs[st.id].payload.reserve?.bundles?.length ?? 0 })));
  const up = parse(fs.existsSync(path.join(ROOT, "data", "upload", "manifest.json")) ? fs.readFileSync(path.join(ROOT, "data", "upload", "manifest.json"), "utf8") : null, null);
  if (up) console.log(`data/upload: ${up.files.map(f => `${f.file} ${f.teamRows ?? f.teamEntries} + ${f.addedRows ?? f.addedEntries}`).join("; ")}.`);
  if (testCounts.total != null) console.log(`Test chats: ${testCounts.total} products, ${testCounts.newThisRun} new this run.`);
  console.log(`Snapshot: ${totals.products} products (${totals.available} for sale, ${totals.team} from the team's catalog); trend links: ${trendTotals || "none"}.`);
  if (walmart) console.log(`Walmart API calls this run: ${caller.calls()}; today so far: ${walmart.callsToday()}.`);
  snapshotDb.prepare("INSERT OR REPLACE INTO runs (observed_at, products, api_calls, note) VALUES (?, ?, ?, ?)").run(observedAt, totals.products, caller?.calls() ?? 0, `build-demo-data${only ? ` --step ${only}` : ""}`);
}
for (const note of notes) console.log(`Note: ${note}`);
snapshotDb.close();
process.exit(0);
