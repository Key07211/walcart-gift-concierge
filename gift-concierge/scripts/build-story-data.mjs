// Records a real agent run for each demo story, so clicking a story later is instant.
//
//   node scripts/build-story-data.mjs            all three stories
//   node scripts/build-story-data.mjs maya       just one (the others in the file are kept)
//   node scripts/build-story-data.mjs --card-only [maya]   only write the card messages again (no agent run)
//   node scripts/build-story-data.mjs --picks [maya]       build from research/story-picks.json instead (step 33; no Claude)
//
// Each story runs exactly as it does when a shopper clicks it with no prepared data: the server's own story route,
// the live agent, live Walmart search. What it showed, the reserve it kept back for Refresh, every product it found,
// a short replay of its progress and a card message are written to data/story-runs.json. That file is ignored by
// git on purpose: it holds Walmart API data, which the API terms do not allow passing on, so each teammate builds
// it with their own keys. Running it again replaces the stories it runs.
import fs from "node:fs";
import path from "node:path";
import { config, loadQuestionnaire, ROOT } from "../server/config.mjs";
import { openDb, parse } from "../server/db.mjs";
import { createWalmart } from "../server/walmart.mjs";
import { costUsd, createClaudeClient } from "../server/agent.mjs";
import { createApp } from "../server/index.mjs";
import { loadResearch, withCategorySignals } from "../server/research.mjs";
import { createMomentum, loadTrendTable } from "../server/trends.mjs";

const REPLAY_TYPES = new Set(["search", "found", "details", "reviews", "related", "trends", "momentum", "checking"]);

// Step 33: --picks builds the stories from the gifts we chose (research/story-picks.json). No Claude, Walmart only.
//   node scripts/build-story-data.mjs --picks [story] [--picks-file <file>] [--out <file>]
if (process.argv.includes("--picks")) {
  const { buildFromPicks } = await import("../server/story-picks.mjs");
  const args = process.argv.slice(2), valueOf = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const values = new Set([valueOf("--picks-file"), valueOf("--out")].filter(Boolean));
  const story = args.find(a => !a.startsWith("--") && !values.has(a)) ?? null;
  const research = loadResearch(path.join(ROOT, "research"), { trendSupplement: config.trendSupplementFile });
  const walmart = createWalmart({ db: openDb(":memory:"), ...config.walmart });
  if (!walmart.configured) { console.error("The Walmart keys are needed (WALMART_* in .env)."); process.exit(1); }
  const day = new Date(), today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  const code = await buildFromPicks({ only: story, picksFile: path.resolve(valueOf("--picks-file") ?? path.join(ROOT, "research", "story-picks.json")),
    outFile: path.resolve(valueOf("--out") ?? config.storyRunsFile), walmart, research, questionnaire: loadQuestionnaire(),
    // Step 35: a keyword measured in a rising category (the team's category signals) can carry a pin too.
    trendTable: withCategorySignals([...loadTrendTable(config.trendsFile), ...research.trends], research.categorySignals), today });
  process.exit(code);
}

if (!config.hasClaudeCredential) { console.error("A Claude credential is needed: the stories are recorded from real agent runs."); process.exit(1); }
const research = loadResearch(path.join(ROOT, "research"), { trendSupplement: config.trendSupplementFile });
const cardOnly = process.argv.includes("--card-only");
const only = process.argv.slice(2).find(a => !a.startsWith("--"));
const wanted = only ? research.stories.filter(s => s.id === only) : research.stories;
if (!wanted.length) { console.error(`No story called "${only}". Stories: ${research.stories.map(s => s.id).join(", ")}`); process.exit(1); }
/** The replay is the first steps of the run, ending on a result rather than a search still waiting for one. */
function trimReplay(events) {
  const out = events.filter(e => REPLAY_TYPES.has(e.type)).slice(0, 12).map(({ seq, ...e }) => (e.thumbnails ? { ...e, thumbnails: e.thumbnails.slice(0, 4) } : e));
  while (out.length && out.at(-1).type === "search") out.pop();
  return out;
}

// A throwaway database for the runs; Walmart's cache and call count go into it too, so the app's own data is untouched.
const db = openDb(":memory:");
const walmart = createWalmart({ db, ...config.walmart });
if (!walmart.configured) { console.error("The Walmart keys are needed (WALMART_* in .env)."); process.exit(1); }
const client = createClaudeClient();
const app = createApp({ db, walmart, client, momentum: createMomentum({ db }), trendTable: [...loadTrendTable(config.trendsFile), ...research.trends],
  research, questionnaire: loadQuestionnaire(), storyRuns: () => null,
  // Recording has no shopper waiting, so the agent gets more turns and time than a live chat to finish with its reserve.
  settings: { ...config, limits: { ...config.limits, agentTurns: 16, runSeconds: 150 } } });
const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Story recorder" }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const call = async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();

/** Follow a run's progress stream until it is done. */
async function follow(sessionId) {
  const response = await fetch(`${base}/api/sessions/${sessionId}/events`, { headers: { cookie } });
  const reader = response.body.getReader(), decoder = new TextDecoder(), events = [];
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
      if (!chunk.startsWith("data: ")) continue;
      const event = JSON.parse(chunk.slice(6));
      if (event.type === "done") { reader.cancel(); return events; }
      events.push(event);
    }
  }
  return events;
}

/** One short card message in the shopper's voice, with {name} where the name goes. */
async function cardMessage(answers) {
  const interests = (answers.interests ?? []).map(i => i.split("/").pop()).join(", ");
  const response = await client.messages.create({ model: config.model, max_tokens: 1500, messages: [{ role: "user", content:
    `Write a short, warm gift card message (25 to 40 words) in the voice of a shopper, for a ${answers.occasion} gift to their ${String(answers.relationship).toLowerCase()}, who loves ${interests || "lots of things"}. ` +
    `Open with the occasion's greeting and {name}, for example "Happy birthday, {name}!". One paragraph: no "Dear", no sign-off, no signature. ` +
    `Plain English, no emojis, no quotation marks. Reply with only the message.` }] });
  const text = response.content.filter(b => b.type === "text").map(b => b.text).join(" ").trim();
  const usage = { input: response.usage?.input_tokens ?? 0, output: response.usage?.output_tokens ?? 0, cacheWrite: 0, cacheRead: 0 };
  return { text, cost: costUsd(usage) };
}

const file = config.storyRunsFile;
const existing = parse(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, {});
const out = { _note: "Prepared demo-story runs. Holds Walmart API data: keep it out of git. Rebuild with node scripts/build-story-data.mjs.", stories: { ...(existing.stories ?? {}) } };
const summaries = [];
if (cardOnly) {
  for (const story of wanted) {
    const run = out.stories[story.id];
    if (!run) { console.warn(`  ${story.id}: no recorded run yet; record it first.`); continue; }
    const card = await cardMessage(story.answers);
    if (card.text) run.greeting = card.text;  // an empty answer keeps the card message already there
    run.progress = trimReplay(run.progress ?? []);
    summaries.push({ story: story.id, card: card.text, costUsd: card.cost.toFixed(5) });
  }
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.table(summaries);
  process.exit(0);
}
try {
  // One retry per story when the agent does not present (the run then fell back to rule-based picks).
  for (const story of wanted) for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    console.log(`Recording ${story.shopper}'s story${attempt > 1 ? " (retry)" : ""}…`);
    const { id } = await call("/api/sessions", { story: story.id });
    const events = await follow(id);
    const { session } = await call(`/api/sessions/${id}`);
    const row = db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ? ORDER BY version LIMIT 1").get(id);
    if (!row) { console.error(`  No recommendations came back for ${story.id}; skipped.`); continue; }
    const payload = JSON.parse(row.payload_json);
    const products = db.prepare("SELECT item_id, product_json, detailed FROM session_products WHERE session_id = ?").all(id)
      .map(p => ({ product: JSON.parse(p.product_json), detailed: Boolean(p.detailed) }));
    const card = await cardMessage(session.answers);
    const replay = trimReplay(events);
    const seconds = Math.round((Date.now() - started) / 1000);
    const cost = (session.usage?.costUsd ?? 0) + card.cost;
    if (payload.source !== "agent" && attempt === 1) {
      console.warn(`  ${story.id}: the agent did not present; trying once more.`);
      summaries.push({ story: story.id, topPick: "(retried)", source: payload.source, seconds, costUsd: cost.toFixed(4), agentCalls: session.usage?.calls ?? 0 });
      continue;
    }
    out.stories[story.id] = { recordedAt: new Date().toISOString(), model: config.model, seconds, costUsd: Math.round(cost * 1e6) / 1e6,
      payload, products, greeting: card.text, progress: replay };
    summaries.push({ story: story.id, topPick: payload.topPick?.product.name.slice(0, 60) ?? "(none)", alternatives: payload.alternatives?.length ?? 0,
      bundles: payload.bundles?.length ?? 0, reserveSingles: payload.reserve?.singles?.length ?? 0, reserveBundles: payload.reserve?.bundles?.length ?? 0,
      products: products.length, seconds, costUsd: cost.toFixed(4), source: payload.source,
      agentCalls: session.usage?.calls ?? 0 });
    if (payload.source !== "agent") console.warn(`  ${story.id}: the agent did not present twice, so this is the rule-based fallback.`);
    if (payload.source !== "agent") {
      // What the agent last said, to see why it stopped.
      for (const m of db.prepare("SELECT role, content_json FROM messages WHERE session_id = ? AND phase = 'main' ORDER BY id DESC LIMIT 3").all(id).reverse()) {
        const content = parse(m.content_json, "");
        const blocks = Array.isArray(content) ? content : [{ type: "text", text: String(content) }];
        console.warn(`  ${m.role}: ${blocks.map(x => x.type === "text" ? `text "${x.text.slice(0, 300)}"` : x.type === "tool_use" ? `tool_use ${x.name} ${JSON.stringify(x.input).slice(0, 300)}` : x.type === "tool_result" ? `tool_result ${String(x.content).slice(0, 400)}` : x.type).join(" | ")}`);
      }
    }
    break;
  }
} finally { server.close(); }

fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.table(summaries);
console.log(`Wrote ${path.relative(ROOT, file)} (${Object.keys(out.stories).join(", ")}).`);
process.exit(0);
