// Step 33: a demo story built from picks we chose (research/story-picks.json), not from a recording. No Claude: each item's
// data comes from the story's Walmart searches (its `sources` and its Trending keywords), every item is checked against the story's brief, each Trending flag is checked against both
// sources (the team's rising keyword, and Walmart's best-seller order for it), and the result is written in the shape a
// recorded run has, so playback needs nothing new. Used by `node scripts/build-story-data.mjs --picks [story]`.
import fs from "node:fs";
import path from "node:path";
import { exclusionPhrases, isBannedProduct, matchesExclusion, validateAnswers } from "./brief.mjs";
import { deliveryNote, deliveryPlan } from "./delivery.mjs";
import { isEligibleTrend, trendFlagOf } from "./research.mjs";
import { ageMismatch, genderMismatch, notAGiftAlone, seasonMismatch, statedAges } from "./gift-rules.mjs";

export { statedAges };

/** The sorts Walmart's search takes (server/walmart.mjs); a source's sort must be one of them. */
const SORTS = new Set(["bestseller", "relevance", "customerRating", "price", "new"]);
const ROLE = { top: "top pick", alternative: "alternative", bundle: "bundle", reserveSingle: "reserve single", reserveBundle: "reserve bundle", trending: "trending" };

// The rules themselves (season words, stated ages, not a gift on its own) are in gift-rules.mjs since step 34, shared
// with live chats; the stop and warning lists below keep their wording.

const money = n => `$${Number(n).toFixed(2)}`;
const short = name => String(name ?? "").split(/,| - | – /)[0].slice(0, 48);
const leaf = interest => String(interest ?? "").split("/").pop();
/** The words for a headline: the interest's last part, or its group when the last part says little ("Gaming/Accessories" → Gaming). */
const headlineWords = interest => (/^(accessories|other|other \/ not sure)$/i.test(leaf(interest)) ? String(interest).split("/")[0] : leaf(interest));
const asEntry = x => (typeof x === "string" || typeof x === "number" ? { id: String(x) } : { ...x, id: String(x?.id ?? "") });
const words = text => new Set((String(text ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(w => w.length > 2).map(w => w.replace(/(ies)$/, "y").replace(/(?<!s)s$/, "")));

/** The story's brief as its chat has it (the same validation and shopping day as the story route). */
export function storyAnswers(questionnaire, story) {
  const { answers, errors } = validateAnswers(questionnaire, story.answers, { today: new Date(`${story.day}T12:00:00`) });
  return { answers: { ...answers, shopping_day: story.day, story_id: story.id }, errors };
}

/**
 * Eligible keywords of the team's table, by topic (lower case); several entries for one topic: the highest score. Step 35:
 * rising itself, or measured in a rising category (the table run through withCategorySignals); a mixed row's never.
 */
export function risingByTopic(trendTable) {
  const out = new Map();
  for (const t of trendTable ?? []) {
    if (!isEligibleTrend(t)) continue;
    const key = String(t.topic).toLowerCase().trim();
    if (!out.has(key) || (t.score ?? 0) > (out.get(key).score ?? 0)) out.set(key, t);
  }
  return out;
}

/**
 * Build one story's run from its picks. Returns { run, failures, warnings, rows, totals }; run is null when anything
 * failed (every failure is listed, not only the first). `today` is the build day (YYYY-MM-DD), stored as checkedOn.
 */
export async function buildCuratedRun({ story, picks, walmart, questionnaire, trendTable, today }) {
  const failures = [], warnings = [];
  const fail = text => failures.push(text), warn = text => warnings.push(text);
  const { answers, errors } = storyAnswers(questionnaire, story);
  if (Object.keys(errors).length) fail(`The story's brief does not validate: ${JSON.stringify(errors)}`);
  if (!picks || typeof picks !== "object") return { run: null, failures: [`No picks for "${story.id}".`], warnings, rows: [], totals: [] };

  // ---- what the picks name
  const top = picks.top ? asEntry(picks.top) : null;
  const alternatives = (picks.alternatives ?? []).map(asEntry);
  const bundles = (picks.bundles ?? []).map(b => ({ title: String(b.title ?? "").trim(), reason: String(b.reason ?? "").trim(), ids: (b.ids ?? []).map(String) }));
  const reserveSingles = (picks.reserve?.singles ?? []).map(asEntry);
  const reserveBundles = (picks.reserve?.bundles ?? []).map(b => ({ title: String(b.title ?? "").trim(), reason: b.reason ? String(b.reason).trim() : null, ids: (b.ids ?? []).map(String) }));
  // Step 39: an entry with `bestseller` (a plain search) instead of `keyword` rests on Walmart's best-seller order alone.
  const trending = (picks.trending ?? []).filter(t => !t.bestseller).map(t => ({ id: String(t.id ?? ""), keyword: String(t.keyword ?? "").trim() }));
  const bestSellers = (picks.trending ?? []).filter(t => t.bestseller).map(t => ({ id: String(t.id ?? ""), query: String(t.bestseller).trim() }));
  if (!top && !bundles.length) fail("The picks have neither a top pick nor a bundle.");
  if (top && !top.reason) fail(`Top pick ${top.id}: it needs a reason.`);
  for (const a of alternatives) if (!a.reason) fail(`Alternative ${a.id}: it needs a reason.`);
  for (const [i, b] of bundles.entries()) { if (!b.title) fail(`Bundle ${i + 1}: it needs a title.`); if (!b.reason) fail(`Bundle ${i + 1} ("${b.title}"): it needs a reason.`); }
  if (typeof picks.greeting !== "string" || !picks.greeting.trim()) fail("The picks need a greeting (the card message, with {name}).");
  const wantAlternatives = 4, wantBundles = answers.gift_type === "Curated bundle" && Number(answers.bundle_size ?? 3) >= 5 ? 3 : 5;
  if (top && alternatives.length !== wantAlternatives) warn(`${alternatives.length} alternatives (the page is made for ${wantAlternatives}).`);
  if (bundles.length && bundles.length !== wantBundles) warn(`${bundles.length} bundles shown (the page is made for ${wantBundles} for this story).`);

  // Every id with the places it is used, in the order the page shows them.
  const uses = new Map();
  const use = (id, role) => { if (!uses.has(id)) uses.set(id, []); uses.get(id).push(role); };
  if (top) use(top.id, ROLE.top);
  alternatives.forEach(a => use(a.id, ROLE.alternative));
  bundles.forEach((b, i) => b.ids.forEach(id => use(id, `${ROLE.bundle} ${i + 1}`)));
  reserveSingles.forEach(r => use(r.id, ROLE.reserveSingle));
  reserveBundles.forEach((b, i) => b.ids.forEach(id => use(id, `${ROLE.reserveBundle} ${i + 1}`)));
  for (const id of uses.keys()) if (!/^\d+$/.test(id)) fail(`"${id}" (${uses.get(id).join(", ")}) is not a Walmart item id.`);
  for (const t of trending) if (!uses.has(t.id)) fail(`Trending entry ${t.id} ("${t.keyword}") is not one of this story's products.`);
  for (const t of bestSellers) if (!uses.has(t.id)) fail(`Best-seller entry ${t.id} ("${t.query}") is not one of this story's products.`);
  if (failures.length) return { run: null, failures, warnings, rows: [], totals: [] };

  // ---- 1. every product's data comes from Walmart search results, as a live chat sees them (the item lookup answers
  // with another seller's offer, or "Not available", for some items that search and walmart.com show from Walmart).
  // The Trending keywords' best-seller searches run first (one per keyword, 25, no price limit), then the story's
  // `sources` in order; each id takes its product from the first result set that holds it. No lookup.
  const rising = risingByTopic(trendTable), searched = new Map(), resultSets = [];
  for (const t of trending) {
    const entry = rising.get(t.keyword.toLowerCase());
    if (!entry) { fail(`Trending "${t.keyword}" for item ${t.id}: not a rising keyword in the team's table.`); continue; }
    if (searched.has(entry.topic)) continue;
    try {
      const list = (await walmart.search({ query: entry.topic, sort: "bestseller", limit: 25 })).products ?? [];
      searched.set(entry.topic, list); resultSets.push(list);
    } catch (error) { searched.set(entry.topic, null); fail(`Trending "${t.keyword}": the best-seller search failed (${error.message}).`); }
  }
  // Step 39: the best-seller entries' searches (the plain words, best sellers first, 25, no price limit).
  const bestLists = new Map();
  for (const t of bestSellers) {
    if (!t.query) { fail(`Best-seller entry ${t.id}: it needs the search words.`); continue; }
    if (bestLists.has(t.query)) continue;
    try { const list = (await walmart.search({ query: t.query, sort: "bestseller", limit: 25 })).products ?? []; bestLists.set(t.query, list); resultSets.push(list); }
    catch (error) { bestLists.set(t.query, null); fail(`Best seller "${t.query}": the search failed (${error.message}).`); }
  }
  for (const [i, s] of (picks.sources ?? []).entries()) {
    const query = String(s?.query ?? "").trim(), sort = s?.sort ?? "bestseller";
    const minPrice = s?.min != null ? Number(s.min) : undefined, maxPrice = s?.max != null ? Number(s.max) : undefined;
    if (!query) { fail(`Source ${i + 1}: it needs a query.`); continue; }
    if (!SORTS.has(sort)) { fail(`Source ${i + 1} ("${query}"): sort "${sort}" is not one of ${[...SORTS].join(", ")}.`); continue; }
    if ([minPrice, maxPrice].some(v => v !== undefined && !(v >= 0))) { fail(`Source ${i + 1} ("${query}"): min and max must be numbers.`); continue; }
    try { resultSets.push((await walmart.search({ query, sort, limit: 25, minPrice, maxPrice })).products ?? []); }
    catch (error) { fail(`Source ${i + 1} ("${query}"): the search failed (${error.message}).`); }
  }
  const found = new Map(), ids = [...uses.keys()];
  for (const list of resultSets) for (const p of list) if (!found.has(String(p.id))) found.set(String(p.id), p);
  for (const id of ids) if (!found.has(id)) fail(`Item ${id} (${uses.get(id).join(", ")}) was not in any of the story's searches; add a source that finds it.`);
  if (failures.length) return { run: null, failures, warnings, rows: [], totals: [] };
  const product = id => found.get(id);

  // ---- 2. the checks, on every shown and reserve product
  const budget = Number(answers.budget), age = Number.isFinite(Number(answers.age)) && answers.age != null ? Number(answers.age) : null;
  const phrases = exclusionPhrases(answers);
  for (const id of ids) {
    const p = product(id), where = `Item ${id} "${short(p.name)}" (${uses.get(id).join(", ")})`;
    if (!(Number(p.price) > 0)) fail(`${where}: no price.`);
    else if (p.price > budget) fail(`${where}: ${money(p.price)} is over the budget of ${money(budget)}.`);
    const excluded = matchesExclusion(p, phrases);
    if (excluded) fail(`${where}: the brief excludes "${excluded}".`);
    if (isBannedProduct(p)) fail(`${where}: a kind of product the concierge never recommends.`);
    const season = seasonMismatch(p, answers.occasion);
    if (season) fail(`${where}: "${season}" is a Christmas-season word and this story is for ${answers.occasion}.`);
    const ages = ageMismatch(p, age);
    if (ages) fail(`${where}: its stated ages (${ages.said ? `"${ages.said}": ` : ""}${ages.max == null ? `${+ages.min.toFixed(1)}+` : `${+ages.min.toFixed(1)}-${+ages.max.toFixed(1)}`}) leave out ${/^(8|11|18|8\d)$/.test(String(age)) ? "an" : "a"} ${age}-year-old.`);
    // Round 2 (R2): made for the other gender is a warning here, not a stop (we chose the picks ourselves).
    const gendered = genderMismatch(p, answers.gender);
    if (gendered) warn(`${where}: "${gendered}" names the other gender (the recipient is ${String(answers.gender).toLowerCase()}).`);
    if (notAGiftAlone(p)) fail(`${where}: not a gift on its own (a replacement band, strap, refill or part).`);
    if (!p.image) warn(`${where}: no picture.`);
    if (!(Number(p.reviews) >= 20)) warn(`${where}: ${Number(p.reviews) || 0} reviews.`);
    if (p.soldByWalmart === false) warn(`${where}: sold by ${p.seller || "a marketplace seller"}, not Walmart.`);
  }
  // Bundles: their total, their size, no item twice among the shown ones, the top bundle apart from the top pick.
  const curatedSize = answers.gift_type === "Curated bundle" ? Number(answers.bundle_size ?? 3) : null;
  const total = items => Math.round(items.reduce((sum, p) => sum + Number(p.price), 0) * 100) / 100;
  const checkBundle = (b, label) => {
    const items = b.ids.map(product), sum = total(items);
    if (sum > budget) fail(`${label} "${b.title}": the total ${money(sum)} is over the budget of ${money(budget)}.`);
    if (curatedSize ? b.ids.length !== curatedSize : ![2, 3].includes(b.ids.length)) fail(`${label} "${b.title}": ${b.ids.length} items; this story's bundles have ${curatedSize ?? "2 or 3"}.`);
    if (new Set(b.ids).size !== b.ids.length) fail(`${label} "${b.title}": an item is in it twice.`);
  };
  bundles.forEach((b, i) => checkBundle(b, `Bundle ${i + 1}`));
  reserveBundles.forEach((b, i) => checkBundle(b, `Reserve bundle ${i + 1}`));
  const inShownBundles = new Map();
  bundles.forEach((b, i) => b.ids.forEach(id => { if (inShownBundles.has(id) && inShownBundles.get(id) !== i) fail(`Item ${id} "${short(product(id).name)}" is in bundles ${inShownBundles.get(id) + 1} and ${i + 1}.`); else inShownBundles.set(id, i); }));
  if (top && bundles[0]?.ids.includes(top.id)) fail(`The top bundle "${bundles[0].title}" holds the top pick (${top.id}).`);
  const singles = [top, ...alternatives].filter(Boolean).map(s => s.id);
  if (new Set(singles).size !== singles.length) fail("A single gift is shown twice.");

  // ---- 3. Trending: rising in the team's table (checked in step 1), and among Walmart's best sellers for that keyword
  const pins = new Map();
  for (const t of trending) {
    const entry = rising.get(t.keyword.toLowerCase());
    const list = entry ? searched.get(entry.topic) : null;
    if (!list) continue;
    const rank = list.findIndex(p => String(p.id) === t.id) + 1;
    if (!rank) { fail(`Trending "${t.keyword}" for item ${t.id} "${short(product(t.id).name)}": not among Walmart's ${list.length} best sellers for that search.`); continue; }
    pins.set(t.id, { ...trendFlagOf(entry), walmartRank: rank, checkedOn: today });
  }
  for (const t of bestSellers) {
    const list = bestLists.get(t.query);
    if (!list) continue;
    if (pins.has(t.id)) continue;  // a keyword's flag says more: it stays
    const rank = list.findIndex(p => String(p.id) === t.id) + 1;
    if (!rank) { fail(`Best seller "${t.query}" for item ${t.id} "${short(product(t.id).name)}": not among Walmart's ${list.length} best sellers for that search.`); continue; }
    pins.set(t.id, { topic: t.query, growthPct: null, windowEnd: null, own: "walmart", walmartRank: rank, checkedOn: today });
  }
  if (failures.length) return { run: null, failures, warnings, rows: [], totals: [] };

  // ---- 4. the run, in the shape a recorded run has
  const topPick = top ? { product: product(top.id), headline: String(top.headline ?? (top.interest ? `For their love of ${headlineWords(top.interest)}` : "Our best match")).slice(0, 90),
    reason: String(top.reason), matchedInterests: top.interest ? [String(top.interest)] : [] } : null;
  const alt = a => ({ product: product(a.id), reason: String(a.reason), matchedInterest: a.interest ? String(a.interest) : null });
  const bundle = b => { const items = b.ids.map(product); return { title: b.title, ...(b.reason ? { reason: b.reason } : {}), items, total: total(items) }; };
  const reserveSingle = r => ({ product: product(r.id), ...(r.reason ? { reason: String(r.reason) } : {}), matchedInterest: r.interest ? String(r.interest) : null });
  const shownBundles = bundles.map(bundle);
  const shown = [...new Set([...singles, ...bundles.flatMap(b => b.ids)])];
  let store = null;
  try { if (answers.delivery_zip && walmart.stores) store = (await walmart.stores(answers.delivery_zip)).stores?.[0] ?? null; } catch { store = null; }
  const payload = {
    topPick, alternatives: alternatives.map(alt), bundles: shownBundles,
    open: picks.open ?? null, followUp: picks.follow_up ?? null,
    // What the page expects of a set the assistant made: "rules" would show the fallback note.
    source: "agent", curated: true, shown,
    reserve: { singles: reserveSingles.map(reserveSingle), bundles: reserveBundles.map(bundle) },
    // Worked out the way a live presentation does it (saveRecommendations), for this brief on the story's day.
    delivery: deliveryNote(deliveryPlan(answers), store)
  };
  const builtAt = new Date().toISOString();
  const run = { recordedAt: builtAt, builtAt, curated: true, model: null, seconds: 0, costUsd: 0, payload,
    products: ids.map(id => ({ product: product(id), detailed: true, ...(pins.has(id) ? { trending: pins.get(id) } : {}) })),
    greeting: picks.greeting.trim(), progress: replaySteps(picks.searches ?? [], ids.map(product), { budget, interestOf: interestCredit(top, alternatives, reserveSingles) }, warn) };

  const rows = [];
  const row = (role, p) => rows.push({ role, id: p.id, name: short(p.name), price: money(p.price), seller: p.seller ?? "", rating: p.rating != null ? `${p.rating} (${p.reviews ?? 0})` : `- (${p.reviews ?? 0})`,
    trending: pins.has(String(p.id)) ? `${pins.get(String(p.id)).topic} #${pins.get(String(p.id)).walmartRank}` : "" });
  if (topPick) row("top pick", topPick.product);
  payload.alternatives.forEach((a, i) => row(`alternative ${i + 1}`, a.product));
  shownBundles.forEach((b, i) => b.items.forEach(p => row(`bundle ${i + 1}`, p)));
  const totals = shownBundles.map((b, i) => ({ bundle: i + 1, title: b.title, items: b.items.length, total: money(b.total), budget: money(budget) }));
  return { run, failures, warnings, rows, totals };
}

/** Which questionnaire interest a product was credited to in the picks, by id. */
function interestCredit(top, alternatives, reserve) {
  const map = new Map();
  for (const e of [top, ...alternatives, ...reserve]) if (e?.interest) map.set(e.id, leaf(e.interest));
  return id => map.get(String(id)) ?? "";
}

/**
 * The "searching" replay: each line a search step and a found step. A product is credited to the line sharing most
 * words with its name, category and credited interest (first line on a tie); a product sharing none is not counted.
 */
export function replaySteps(searches, products, { budget, interestOf = () => "" }, warn = () => {}) {
  const lines = searches.map(s => String(s ?? "").trim()).filter(Boolean).slice(0, 6);
  const credited = lines.map(() => []);
  for (const p of products) {
    const mine = words(`${p.name} ${p.category ?? ""} ${interestOf(p.id)}`);
    let best = -1, score = 0;
    lines.forEach((line, i) => { const n = [...words(line)].filter(w => mine.has(w)).length; if (n > score) { score = n; best = i; } });
    if (best >= 0) credited[best].push(p);
  }
  const steps = [];
  lines.forEach((query, i) => {
    if (!credited[i].length) warn(`The search line "${query}" is credited with none of the story's products.`);
    steps.push({ type: "search", query, maxPrice: budget });
    steps.push({ type: "found", query, count: credited[i].length, thumbnails: credited[i].slice(0, 4).map(p => p.thumbnail).filter(Boolean) });
  });
  return steps;
}

/** Read a JSON file of runs ({ stories }) or an empty one. */
export function readRuns(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

/** Put the built stories into the runs file; every other story in it is kept as it is. */
export function writeRuns(file, built) {
  const existing = readRuns(file);
  const out = { _note: existing._note ?? "Prepared demo-story runs. Holds Walmart API data: keep it out of git. Rebuild with node scripts/build-story-data.mjs.",
    stories: { ...(existing.stories ?? {}), ...built } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  return out;
}

/**
 * The --picks mode of the builder. Builds every named story (or every story the picks file has), prints its failures,
 * warnings and table, writes the ones that passed, and returns the exit code (1 when any story stopped).
 */
export async function buildFromPicks({ only = null, picksFile, outFile, walmart, research, questionnaire, trendTable, today, log = console }) {
  let picks;
  try { picks = JSON.parse(fs.readFileSync(picksFile, "utf8")).stories ?? {}; }
  catch (error) { log.error(`Cannot read the picks file ${picksFile}: ${error.message}`); return 1; }
  const ids = only ? [only] : Object.keys(picks);
  const built = {};
  let code = 0;
  for (const id of ids) {
    const story = research.stories.find(s => s.id === id);
    if (!story) { log.error(`${id}: no such story. Stories: ${research.stories.map(s => s.id).join(", ")}`); code = 1; continue; }
    if (!picks[id]) { log.error(`${id}: the picks file has no entry for this story.`); code = 1; continue; }
    log.log(`\n${story.shopper}'s story (${id})`);
    const result = await buildCuratedRun({ story, picks: picks[id], walmart, questionnaire, trendTable, today });
    for (const w of result.warnings) log.log(`  warning: ${w}`);
    if (result.failures.length) {
      for (const f of result.failures) log.error(`  STOP: ${f}`);
      log.error(`  ${id} was not written (${result.failures.length} problem${result.failures.length === 1 ? "" : "s"}).`);
      code = 1; continue;
    }
    if (log.table) { log.table(result.rows); log.table(result.totals); } else log.log(JSON.stringify(result.rows));
    built[id] = result.run;
  }
  if (Object.keys(built).length) {
    const out = writeRuns(outFile, built);
    log.log(`\nWrote ${Object.keys(built).join(", ")} to ${outFile} (the file now has ${Object.keys(out.stories).join(", ")}).`);
  }
  return code;
}
