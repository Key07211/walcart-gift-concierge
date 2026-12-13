// Step 25: when a search finds nothing. Three layers, tried after the agent and the plain rule-based search have both
// come back empty:
//   1. widen, and say what was widened: broader words, then neighbouring interests (and the team's gift ideas for the
//      age group, and rising trend keywords), then the closest items up to 20% over the budget, each flagged;
//   2. still nothing: say where it got stuck, with up to four one-tap ways on;
//   3. the second time in one chat (or "Surprise me"): well-loved gifts for the occasion, so no one leaves empty-handed.
// Walmart itself not answering is none of these: one apologetic line and a Try again button.
// Exclusions, gifts already given and the availability checks are never relaxed.
import { interestLabel, searchTerm } from "./brief.mjs";
import { saveRecommendations, tallySearch, usable, validatePresentation } from "./tools.mjs";
import { interestQueries, nameOfInterest, score, spread, topUpBundles } from "./agent.mjs";
import { trendIsCurrent } from "./research.mjs";
import { RULE_WORDS } from "./gift-rules.mjs";

export const OVER_BUDGET = 1.2;  // the only place the budget bends: this fallback, at most 20% over
const SEARCH = { sort: "bestseller", limit: 12 };

/** The lines the shopper reads (VV-5). {placeholders} are filled in below. */
export const RESCUE_LINES = {
  widened: (interest, budget, wider) => `I'm sorry, I couldn't find quite the right match for ${interest} under ${budget}, so I looked a little wider${wider}. I hope one of these feels close.`,
  nothing: "I'm so sorry. I wasn't able to find a gift that fits yet, and I know that's frustrating when you're looking for something special. Here are a few ways we can keep going together.",
  safetyNet: occasion => `I'm really sorry to keep you waiting. So you're not left empty-handed, here are some well-loved gifts for ${occasion}.`,
  walmart: "I'm sorry, Walmart's product search isn't responding right now. This is on our side, not yours. Your answers are saved, and you can try again in a moment."
};

// Interests next to each other, for a whole group (a sub-interest's neighbours are its siblings in the questionnaire).
const NEIGHBOUR_GROUPS = {
  "Gaming": ["Games & puzzles", "Technology"], "Technology": ["Gaming", "Music"], "Fashion & accessories": ["Jewelry", "Beauty & self-care"],
  "Jewelry": ["Fashion & accessories", "Beauty & self-care"], "Beauty & self-care": ["Fashion & accessories", "Home & decor"],
  "Sports & fitness": ["Outdoors & adventure", "Travel"], "Outdoors & adventure": ["Sports & fitness", "Travel"],
  "Arts & crafts": ["Books & stationery", "Home & decor"], "Cooking & baking": ["Food & drinks", "Home & decor"],
  "Food & drinks": ["Cooking & baking", "Home & decor"], "Home & decor": ["Gardening", "Cooking & baking"],
  "Movies & entertainment": ["Collectibles", "Games & puzzles"], "Books & stationery": ["Arts & crafts", "Movies & entertainment"],
  "Music": ["Technology", "Movies & entertainment"], "Toys & imaginative play": ["Games & puzzles", "Collectibles"],
  "Games & puzzles": ["Toys & imaginative play", "Gaming"], "Collectibles": ["Movies & entertainment", "Toys & imaginative play"],
  "Travel": ["Outdoors & adventure", "Technology"], "Gardening": ["Home & decor", "Outdoors & adventure"],
  "Pets & animals": ["Home & decor", "Outdoors & adventure"], "Automotive": ["Technology", "Outdoors & adventure"]
};

const dollars = n => `$${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)}`;
const lower = text => String(text ?? "").toLowerCase();
const words = text => lower(text).replace(/&/g, " ").replace(/\s+/g, " ").trim();
/** "watches", "watches or golf": how a line names what the shopper asked for. */
export function interestPhrase(answers) {
  const queries = interestQueries(answers).filter(q => q.label && q.label !== answers.occasion);
  const names = [...new Set(queries.map(q => lower(nameOfInterest(queries)(q.label))))].slice(0, 2);
  return names.length ? names.join(" or ") : `a ${lower(answers.occasion ?? "gift")} gift`;
}
const OCCASION_NOUNS = new Set(["birthday", "anniversary", "graduation", "wedding"]);
/** "a birthday", "Christmas", "Mother's Day", "saying thank you". */
export function occasionPhrase(occasion) {
  const o = String(occasion ?? "").trim();
  if (OCCASION_NOUNS.has(o.toLowerCase())) return `a ${o.toLowerCase()}`;
  if (/^thank you$/i.test(o)) return "saying thank you";
  if (/^just because$/i.test(o)) return "any day";
  if (!o || /^other$/i.test(o)) return "any occasion";
  return o;
}

/** Neighbouring interests (questionnaire paths) of the shopper's own, nearest first, none already chosen. */
export function neighbourInterests(answers, questionnaire, research = null) {
  const options = questionnaire?.questions?.find(q => q.id === "interests")?.options ?? {};
  const chosen = new Set(answers.interests ?? []), out = [];
  const add = path => { if (path && !chosen.has(path) && !out.includes(path)) out.push(path); };
  for (const path of answers.interests ?? []) {
    const [group, child] = path.split("/");
    if (child) for (const sibling of options[group] ?? []) add(`${group}/${sibling}`);
  }
  for (const path of answers.interests ?? []) {
    for (const group of NEIGHBOUR_GROUPS[path.split("/")[0]] ?? []) if (options[group]) add(group);
  }
  // A shopper's own interest (or none) has no place in the list: the team's ideas for the age group say what is near.
  if (!out.length && Number.isInteger(answers.age)) {
    for (const c of research?.concepts ?? []) {
      if (answers.age < c.minAge || (c.maxAge != null && answers.age > c.maxAge)) continue;
      for (const route of c.interests) if (options[route.split("/")[0]] && (!route.includes("/") || (options[route.split("/")[0]] ?? []).includes(route.split("/")[1]))) add(route);
    }
  }
  return out;
}

/** The team's gift ideas for this age group, those touching the given interests first. */
function ideasForAge(research, age, interests = []) {
  if (!Number.isInteger(age)) return [];
  const fits = (research?.concepts ?? []).filter(c => age >= c.minAge && (c.maxAge == null || age <= c.maxAge));
  const touches = c => c.interests.some(route => interests.some(i => route === i || route.startsWith(i + "/") || i.startsWith(route + "/") || route.split("/")[0] === i.split("/")[0]));
  return [...fits.filter(touches), ...fits.filter(c => !touches(c))];
}
/** Rising trend keywords that are still current, those touching the given interests first. */
function risingTopics(trends, day, interests = []) {
  const rising = (trends ?? []).filter(t => t.direction === "rising" && t.topic && trendIsCurrent(t, day)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const touches = t => (t.interests ?? []).some(route => interests.some(i => route.split("/")[0] === i.split("/")[0]));
  return [...rising.filter(touches), ...rising.filter(t => !touches(t))];
}

/**
 * The searches of one rescue, with their counts. Each search's products go through the usual checks (avoid, given,
 * timing); those kept are remembered for the chat like any other search.
 */
function searcher(ctx) {
  const seen = new Set();
  const near = [];  // usable products over the budget (from the wider searches), for the over-budget rung and "Raise budget"
  return {
    near,
    async run(query, { maxPrice, minPrice, sort = SEARCH.sort, label }) {
      const key = `${query}|${maxPrice}|${sort}`;
      if (seen.has(key)) return [];
      seen.add(key);
      ctx.emit({ type: "search", query, maxPrice });
      try {
        const result = await ctx.walmart.search({ query, maxPrice, minPrice, sort, limit: SEARCH.limit });
        const budget = ctx.budget();
        // The counts are about the budget the shopper set: a wider search adds only its near matches.
        tallySearch(ctx, { products: result.products.filter(p => p.price <= budget) });
        const kept = usable(ctx, result.products).kept;
        ctx.remember(kept, true);
        for (const p of kept) if (p.price > budget && !near.some(n => n.item.id === p.id)) near.push({ item: p, label });
        ctx.emit({ type: "found", query, count: kept.length, thumbnails: kept.slice(0, 4).map(p => p.thumbnail).filter(Boolean) });
        return kept.filter(p => p.price <= budget).map(item => ({ item, label }));
      } catch (error) {
        tallySearch(ctx, { error });
        ctx.emit({ type: "note", text: `Search failed: ${error.code ?? error.message}` });
        return [];
      }
    }
  };
}

const allFailed = ctx => Boolean(ctx.stats?.calls) && ctx.stats.errors === ctx.stats.calls;

/**
 * Turn candidates into a set for the page: within-budget ones first (spread across what they were found for, best rated
 * first), then over-budget ones (cheapest first, at most cap). Returns the presented set, or null when it has fewer than
 * `need` single gifts.
 */
async function presentFrom(ctx, entries, { need, cap = null, reason }) {
  const budget = ctx.budget();
  const unique = [], ids = new Set();
  for (const e of entries) if (!ids.has(e.item.id) && !ctx.unavailable?.has(e.item.id)) { ids.add(e.item.id); unique.push(e); }
  const within = unique.filter(e => e.item.price <= budget), over = unique.filter(e => e.item.price > budget && (cap == null || e.item.price <= cap));
  const pools = new Map();
  for (const e of within) { if (!pools.has(e.label)) pools.set(e.label, []); pools.get(e.label).push(e.item); }
  const ordered = [...spread([...pools].map(([label, items]) => ({ label, items })), 12),
    ...over.sort((a, b) => a.item.price - b.item.price || score(b.item) - score(a.item))];
  if (ordered.length < need) return null;
  const lead = ordered.find(e => e.item.image) ?? ordered[0];
  const rest = ordered.filter(e => e !== lead).slice(0, 5);
  const input = {
    top_pick: { item_id: lead.item.id, headline: lead.label ? `For their love of ${lower(lead.label)}` : "A well-loved choice", reason: `${reason(lead)} It is one of the best-rated choices we found.`, matched_interests: lead.label ? [lead.label] : [] },
    alternatives: rest.map(e => ({ item_id: e.item.id, reason: reason(e), matched_interest: e.label ?? undefined })),
    bundles: []
  };
  ctx.emit({ type: "checking" });
  const { payload } = validatePresentation(ctx, input, { repair: true, priceCap: cap ?? budget });
  const singles = (payload.topPick ? 1 : 0) + payload.alternatives.length;
  if (singles < need) return null;
  for (const entry of [payload.topPick, ...payload.alternatives]) if (entry && entry.product.price > budget) entry.overBudget = true;
  payload.source = "rules";
  await topUpBundles(ctx, payload, { search: false });
  saveRecommendations(ctx, payload, null);
  return ctx.result.presented;
}

const withinReason = budget => e => e.label ? `Close to their interest in ${lower(e.label)}, and within your ${dollars(budget)} budget.` : `A well-loved gift, within your ${dollars(budget)} budget.`;
const overReason = budget => e => `${e.label ? `Matches their interest in ${lower(e.label)}` : "A well-loved gift"}, a little over your ${dollars(budget)} budget at $${e.item.price.toFixed(2)}.`;
const mixedReason = budget => e => (e.item.price > budget ? overReason(budget) : withinReason(budget))(e);

/** How many times this chat has already stopped at layer 2 (Walmart outages do not count). */
export function stuckCount(db, sessionId) {
  return db.prepare("SELECT ui_json FROM messages WHERE session_id = ? AND ui_json IS NOT NULL").all(sessionId)
    .map(r => { try { return JSON.parse(r.ui_json); } catch { return null; } })
    .filter(ui => ui?.kind === "stuck" && ui.reason !== "walmart").length;
}

/**
 * The rescue. Returns { presented, note, ui } where ui is the stuck line's buttons (null when a set was found).
 * ctx.stats already holds the counts of the plain rule-based search that came back empty.
 */
export async function rescueSelection(ctx, { questionnaire, research = null, trends = [], day = null, surprise = false } = {}) {
  const answers = ctx.session.answers, budget = ctx.budget(), interest = interestPhrase(answers);
  const walmartLine = () => ({ presented: null, note: RESCUE_LINES.walmart, ui: { kind: "stuck", reason: "walmart", buttons: [{ label: "Try again", action: "retry" }] } });
  if (allFailed(ctx)) return walmartLine();
  const search = searcher(ctx), found = [];
  const minPrice = Math.min(5, budget / 4);
  const second = surprise || stuckCount(ctx.db, ctx.session.id) >= 1;
  const neighbours = neighbourInterests(answers, questionnaire, research);

  if (!surprise) {
    // Rung 1: broader words for the same interests: the interest's group, and the interest's own word alone.
    const broad = [];
    for (const path of (answers.interests ?? []).slice(0, 4)) {
      const [group, child] = path.split("/");
      if (child) broad.push({ query: words(child), label: interestLabel(path) });
      broad.push({ query: words(group), label: interestLabel(path), group: words(group) });
    }
    if (answers.custom_interest) broad.push({ query: words(answers.custom_interest), label: answers.custom_interest });
    for (const q of broad.slice(0, 4)) found.push(...await search.run(q.query, { maxPrice: budget, minPrice, label: q.label }));
    if (allFailed(ctx)) return walmartLine();
    const groups = [...new Set(broad.filter(q => q.group).map(q => q.group))];
    let presented = await presentFrom(ctx, found, { need: 3, reason: withinReason(budget) });
    if (presented) return { presented, note: RESCUE_LINES.widened(interest, dollars(budget), groups.length ? ` across ${groups.slice(0, 2).join(" and ")}` : ""), ui: null };

    // Rung 2: neighbouring interests, then the team's gift ideas for the age group and rising trend keywords.
    const tried = [];  // the neighbours that gave something, for the line
    for (const path of neighbours.slice(0, 3)) {
      const got = await search.run(searchTerm(path), { maxPrice: budget, minPrice, label: interestLabel(path) });
      if (got.length) tried.push(lower(interestLabel(path)));
      found.push(...got);
    }
    for (const idea of ideasForAge(research, answers.age, [...(answers.interests ?? []), ...neighbours]).slice(0, 2)) {
      found.push(...await search.run(`${words(idea.idea)} gift`.slice(0, 80), { maxPrice: budget, minPrice, label: null }));
    }
    for (const trend of risingTopics(trends, day, [...(answers.interests ?? []), ...neighbours]).slice(0, 1)) {
      found.push(...await search.run(words(trend.topic), { maxPrice: budget, minPrice, label: null }));
    }
    if (allFailed(ctx)) return walmartLine();
    presented = await presentFrom(ctx, found, { need: 3, reason: withinReason(budget) });
    if (presented) return { presented, note: RESCUE_LINES.widened(interest, dollars(budget), tried.length ? `, to ${tried.slice(0, 2).join(" and ")}` : ", to popular ideas for their age"), ui: null };

    // Rung 3: the closest items up to 20% over the budget (the wider search also finds the near matches for the buttons).
    for (const q of interestQueries(answers).slice(0, 4)) {
      await search.run(q.query, { maxPrice: Math.round(budget * 2 * 100) / 100, minPrice, label: q.label, sort: "bestseller" });
    }
    if (allFailed(ctx)) return walmartLine();
    const cap = Math.round(budget * OVER_BUDGET * 100) / 100;
    presented = await presentFrom(ctx, [...found, ...search.near], { need: 1, cap, reason: mixedReason(budget) });
    if (presented) return { presented, note: RESCUE_LINES.widened(interest, dollars(budget), ", to a few gifts just over budget"), ui: null };
  }

  if (second) {
    // Layer 3: well-loved gifts for the occasion and the age group, within budget where possible.
    const occasion = answers.occasion ?? "a gift";
    for (const idea of ideasForAge(research, answers.age, answers.interests ?? []).slice(0, 2)) {
      found.push(...await search.run(`${words(idea.idea)} gift`.slice(0, 80), { maxPrice: budget, minPrice, label: null }));
    }
    for (const trend of risingTopics(trends, day, answers.interests ?? []).slice(0, 2)) {
      found.push(...await search.run(words(trend.topic), { maxPrice: budget, minPrice, label: null }));
    }
    found.push(...await search.run(`${words(occasion)} gift`, { maxPrice: budget, minPrice: Math.min(minPrice, budget / 4), label: null }));
    let presented = await presentFrom(ctx, found.map(e => ({ ...e, label: null })), { need: 1, reason: withinReason(budget) });
    if (!presented) {
      // Nothing within budget at all: the cheapest found, flagged.
      await search.run(`${words(occasion)} gift`, { maxPrice: null, minPrice: 0, sort: "price", label: null });
      presented = await presentFrom(ctx, search.near.map(e => ({ ...e, label: null })), { need: 1, cap: Infinity, reason: overReason(budget) });
    }
    if (allFailed(ctx)) return walmartLine();
    if (presented) return { presented, note: RESCUE_LINES.safetyNet(occasionPhrase(occasion)), ui: null };
  }

  // Layer 2: where it got stuck, and a few ways on.
  const s = ctx.stats ?? { returned: 0, hidden: 0, late: 0, kept: 0, blockers: {} };
  const cheapestNear = search.near.map(e => e.item.price).sort((a, b) => a - b)[0] ?? null;
  const blocker = Object.entries(s.blockers ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  let reason;
  if (!s.returned && cheapestNear == null) reason = "interest";
  else if (!s.returned && cheapestNear != null) reason = "budget";
  // Step 34: the gift rules hide things too; their word (season, age, accessory) says so, and there is nothing to remove.
  else if (s.hidden && !s.kept && !s.late && cheapestNear == null && blocker && RULE_WORDS.has(blocker)) reason = blocker === "accessory" ? "accessory" : blocker;
  else if (s.hidden && !s.kept && !s.late && cheapestNear == null && blocker) reason = "exclusion";
  else reason = "general";
  const detail = {
    interest: `Nothing turned up for ${interest} under ${dollars(budget)}.`,
    budget: `The closest gifts for ${interest} start at $${cheapestNear?.toFixed(2)}, above your ${dollars(budget)} budget.`,
    exclusion: `Everything I found for ${interest} matched "${blocker}", which you asked me to leave out.`,
    season: `Everything I found for ${interest} was a Christmas-season item, and this gift is for ${answers.occasion ?? "another occasion"}.`,
    age: `Everything I found for ${interest} was made for a different age.`,
    gender: `Everything I found for ${interest} was made for ${answers.gender === "Female" ? "men" : "women"}.`,
    accessory: `Everything I found for ${interest} was a replacement part or accessory, not a gift on its own.`,
    general: `A few things came close for ${interest}, but none fit the budget, the timing and what to avoid all at once.`
  }[reason];
  const buttons = [];
  if (cheapestNear != null) {
    const raise = Math.min(Math.ceil(cheapestNear / 5) * 5, budget * 2);
    if (raise > budget) buttons.push({ label: `Raise budget to ${dollars(raise)}`, action: "budget", value: raise });
  }
  for (const path of neighbours.slice(0, buttons.length ? 1 : 2)) buttons.push({ label: `Try ${interestLabel(path)}`, action: "interest", value: path });
  if (reason === "exclusion" && blocker) buttons.push({ label: `Remove "${blocker}"`, action: "exclusion", value: blocker });
  if (!second) buttons.push({ label: "Surprise me", action: "surprise" });
  return { presented: null, note: RESCUE_LINES.nothing, ui: { kind: "stuck", reason, detail, buttons: buttons.slice(0, 4) } };
}

/**
 * A tapped button, applied to the brief. Returns { answers, label } or { error }. The label is what the shopper's own
 * line in the chat says.
 */
export function applyAdjustment(answers, questionnaire, { action, value }) {
  const next = { ...answers };
  const budget = Number(answers.budget);
  if (action === "budget") {
    const amount = Math.round(Number(value) * 100) / 100;
    if (!(amount > budget) || amount > budget * 2) return { error: "That budget isn't one of the suggestions." };
    next.budget = amount;
    return { answers: next, label: `Raise budget to ${dollars(amount)}` };
  }
  if (action === "interest") {
    const options = questionnaire?.questions?.find(q => q.id === "interests")?.options ?? {};
    const path = String(value ?? "");
    const [group, child] = path.split("/");
    if (!options[group] || (child && !options[group].includes(child))) return { error: "That interest isn't in the list." };
    next.interests = [path, ...(answers.interests ?? []).filter(p => p !== path)];
    return { answers: next, label: `Try ${interestLabel(path)}` };
  }
  if (action === "exclusion") {
    const phrase = lower(value).trim();
    const parts = String(answers.exclusions ?? "").split(/[,;\n]/);
    const key = part => (lower(part).match(/[a-z0-9]+/g) || []).join(" ");
    const kept = parts.filter(part => !(key(part) === phrase || key(part).endsWith(` ${phrase}`) || key(part).includes(phrase)));
    if (!phrase || kept.length === parts.length) return { error: "That isn't on the list of things to avoid." };
    next.exclusions = kept.map(p => p.trim()).filter(Boolean).join(", ");
    if (!next.exclusions) delete next.exclusions;
    return { answers: next, label: `Remove "${String(value).trim()}"` };
  }
  if (action === "surprise") return { answers: next, label: "Surprise me" };
  if (action === "retry") return { answers: next, label: "Try again" };
  return { error: "That button isn't available." };
}
