// Step 22: a faster live search. The reserve as ids only (rule reasons on Refresh, reasons written afterwards in the
// background), the first round of searches done by code, and the picks streamed to the page as they are written.
// Every Claude client here is a fake; nothing is sent anywhere.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { validateAnswers } from "../server/brief.mjs";
import { buildFirstMessage, fillReserveReasons, PresentationStream, preSearch, recordTiming, refreshSide, runAgent, withPreSearch } from "../server/agent.mjs";
import { createRunContext, runTool, saveRecommendations, toolDefinitions, validatePresentation } from "../server/tools.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const limits = { agentTurns: 8, walmartCallsPerRun: 16, runSeconds: 45 };
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const product = (id, over = {}) => ({
  id: String(id), name: `Product ${id} gaming`, brand: `Brand ${id}`, price: 12, wasPrice: null, rating: 4.5, reviews: 100,
  image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg", categoryPath: `Video Games/Gaming Accessories/${id}`,
  category: `Games ${id}`, categoryId: `1_${id}`, url: `https://www.walmart.com/ip/${id}`, addToCartUrl: "", seller: null, soldByWalmart: true, inStores: true, twoDay: false, preOrder: false,
  flags: [], description: "Nice.", ...over
});

function setup({ failQuery = null, lookup = "ok" } = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Tester')").run().lastInsertRowid);
  const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship) VALUES (?, 'Alexandra', 'Partner')").run(userId).lastInsertRowid);
  const { answers } = validateAnswers(questionnaire, {
    relationship: "Partner", recipient_name: "Alexandra", age: 22, gender: "Male", occasion: "Birthday",
    interests: ["Gaming/Accessories", "Fashion & accessories/Watches"], preferences: "Loves gaming. Email me at shopper@example.com", exclusions: "no headsets",
    budget: 50, gift_type: "Either", delivery_zip: "94704", delivery_deadline: inDays(30)
  });
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json) VALUES (?, ?, ?)").run(userId, recipientId, JSON.stringify(answers)).lastInsertRowid);
  const session = { id: sessionId, userId, recipientId, answers, useCard: true, freshMode: false };
  const calls = [];
  let next = 100;
  const walmart = {
    async search(args) {
      calls.push(["search", args.query]);
      if (failQuery && args.query.toLowerCase().includes(failQuery)) throw Object.assign(new Error("boom"), { code: "WALMART_DOWN" });
      const base = (next += 20);
      return { cached: false, products: Array.from({ length: 10 }, (_, i) => product(base + i, { reviews: 100 + i * 50 })) };
    },
    async lookup(ids) {
      calls.push(["lookup", ids.join(",")]);
      if (lookup === "error") throw Object.assign(new Error("down"), { code: "WALMART_DOWN" });
      // "missing": Walmart no longer returns the first id asked for (it cannot be bought any more).
      const back = lookup === "missing" ? ids.slice(1) : ids;
      return { cached: false, products: back.map(id => ({ ...(ctx?.products.get(id) ?? product(id)), description: "Looked up." })) };
    },
    async reviews(id) { calls.push(["reviews", id]); return { cached: false, average: 4.5, total: 10, distribution: {}, reviews: [{ title: "Great", text: "Loved it", rating: 5 }] }; },
    async related() { return { cached: false, products: [] }; }
  };
  const events = [];
  var ctx = createRunContext({ db, walmart, momentum: { check: async topic => ({ topic, found: false }) }, trendTable: [], session, emit: e => events.push(e), limits });
  return { db, ctx, session, calls, events };
}

/** A fake client whose stream() plays back each turn's blocks, tool inputs in small pieces, as the API sends them. */
function streamingClient(turns) {
  const requests = [], seen = [];
  const play = turn => {
    const events = [];
    turn.content.forEach((block, index) => {
      if (block.type === "tool_use") {
        events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
        const text = JSON.stringify(block.input);
        for (let i = 0; i < text.length; i += 9) events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: text.slice(i, i + 9) } });
      } else {
        events.push({ type: "content_block_start", index, content_block: { type: block.type, text: "" } });
        if (block.type === "text") events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
      }
      events.push({ type: "content_block_stop", index });
    });
    return events;
  };
  return {
    requests, seen,
    messages: {
      stream(params) {
        requests.push(JSON.parse(JSON.stringify(params)));
        const turn = turns.shift();
        const events = play(turn);
        return {
          async *[Symbol.asyncIterator]() { for (const e of events) { seen.push(e); yield e; } },
          finalMessage: async () => ({ content: turn.content, stop_reason: turn.stop_reason, usage: { input_tokens: 10, output_tokens: 5 } })
        };
      },
      async create() { throw new Error("the first run streams"); }
    }
  };
}
const present = (id, input) => ({ content: [{ type: "tool_use", id, name: "present_recommendations", input }], stop_reason: "tool_use" });

test("the tool definitions: the reserve is ids only, the order is fixed, and every tool streams its input", () => {
  const def = toolDefinitions.find(t => t.name === "present_recommendations");
  assert.deepEqual(Object.keys(def.input_schema.properties), ["change_note", "top_pick", "alternatives", "bundles", "reserve_singles", "reserve_bundles", "follow_up"]);
  assert.deepEqual(def.input_schema.properties.reserve_singles.items, { type: "string" });
  assert.deepEqual(Object.keys(def.input_schema.properties.reserve_bundles.items.properties), ["title", "item_ids"]);
  assert.ok(toolDefinitions.every(t => t.eager_input_streaming === true));
  assert.match(def.input_schema.properties.top_pick.properties.reason.description, /One or two sentences/);
});

test("a reserve of ids only is kept without reasons; Refresh swaps it in with rule-made reasons", async () => {
  const { db, ctx, session } = setup();
  ctx.remember(Array.from({ length: 16 }, (_, i) => product(i + 1)), true);
  const { payload, errors } = validatePresentation(ctx, {
    top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
    alternatives: ["2", "3", "4"].map(id => ({ item_id: id, reason: "Another good one for him." })),
    bundles: [{ title: "Desk set", item_ids: ["5", "6"], reason: "Two things for his desk." }],
    reserve_singles: ["7", "8", "9", "2"], reserve_bundles: [{ title: "Gamer kit", item_ids: ["10", "11"] }]
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(payload.reserve.singles.map(r => [r.product.id, r.reason]), [["7", null], ["8", null], ["9", null]], "an item already shown is left out");
  assert.deepEqual(payload.reserve.bundles.map(b => [b.title, b.reason]), [["Gamer kit", null]]);
  saveRecommendations(ctx, payload);
  const next = await refreshSide(ctx, "single", JSON.parse(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(session.id).payload_json));
  assert.deepEqual(next.alternatives.map(a => a.product.id), ["7", "8", "9"]);
  for (const a of next.alternatives) { assert.match(a.reason, /within your \$50 budget/); assert.equal(a.origin, "rules"); }
  const bundles = await refreshSide(ctx, "bundle", JSON.parse(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(session.id).payload_json));
  const kit = bundles.bundles.find(b => b.title === "Gamer kit");
  assert.ok(kit, "the reserve bundle came in");
  assert.equal(kit.origin, "rules");
  assert.match(kit.reason, /together within your \$50 budget/);
});

test("the older story format, with a reason on every reserve entry, still loads as it was", () => {
  const { ctx } = setup();
  ctx.remember(Array.from({ length: 12 }, (_, i) => product(i + 1)), true);
  const { payload } = validatePresentation(ctx, {
    top_pick: { item_id: "1", headline: "x", reason: "He loves gaming and this fits the budget." }, alternatives: [{ item_id: "2", reason: "Another good one." }],
    bundles: [{ title: "Set", item_ids: ["3", "4"], reason: "Fine pair." }],
    reserve_singles: [{ item_id: "7", reason: "A gaming mouse for his setup.", matched_interest: "Gaming" }],
    reserve_bundles: [{ title: "Old kit", item_ids: ["8", "9"], reason: "An older bundle reason." }]
  });
  assert.deepEqual(payload.reserve.singles.map(r => [r.product.id, r.reason, r.matchedInterest]), [["7", "A gaming mouse for his setup.", "Gaming"]]);
  assert.equal(payload.reserve.bundles[0].reason, "An older bundle reason.");
  // The prepared stories on disk, when present, still validate with their reserve.
  const file = new URL("../data/story-runs.json", import.meta.url);
  if (!fs.existsSync(file)) return;
  const runs = JSON.parse(fs.readFileSync(file, "utf8"));
  const run = Object.values(runs.runs ?? runs)[0];
  if (!run?.payload?.reserve) return;
  assert.ok(Array.isArray(run.payload.reserve.singles));
});

test("the reserve's reasons are written in the background: replaced when it works, unchanged when it fails", async () => {
  const { db, ctx, session } = setup();
  ctx.remember(Array.from({ length: 12 }, (_, i) => product(i + 1)), true);
  const { payload } = validatePresentation(ctx, {
    top_pick: { item_id: "1", headline: "x", reason: "He loves gaming and this fits the budget." }, alternatives: [{ item_id: "2", reason: "Another good one." }],
    bundles: [{ title: "Set", item_ids: ["3", "4"], reason: "Fine pair." }], reserve_singles: ["7", "8"], reserve_bundles: [{ title: "Kit", item_ids: ["9", "10"] }]
  });
  const version = saveRecommendations(ctx, payload);
  const read = () => JSON.parse(db.prepare("SELECT payload_json FROM recommendations WHERE session_id = ?").get(session.id).payload_json).reserve;
  // A failure (here an API error) changes nothing.
  const failing = { messages: { create: async () => { throw new Error("overloaded"); } } };
  await assert.rejects(fillReserveReasons({ db, session, version, client: failing, model: "m" }));
  assert.deepEqual(read().singles.map(r => r.reason), [null, null]);
  // A reason for an item no longer in reserve is ignored; the others are written.
  const sent = [];
  const working = { messages: { create: async params => { sent.push(JSON.stringify(params)); return { stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 5 },
    content: [{ type: "tool_use", id: "t1", name: "write_reasons", input: { singles: [{ item_id: "7", reason: "A mouse for the games he plays every night." }, { item_id: "99", reason: "Not in the reserve at all." }],
      bundles: [{ index: 0, reason: "Everything for a long gaming evening." }] } }] }; } } };
  assert.equal(await fillReserveReasons({ db, session, version, client: working, model: "m" }), 2);
  assert.deepEqual(read().singles.map(r => r.reason), ["A mouse for the games he plays every night.", null]);
  assert.equal(read().bundles[0].reason, "Everything for a long gaming evening.");
  assert.ok(!sent[0].includes("Alexandra") && !sent[0].includes("94704") && !sent[0].includes("example.com"), "no name, ZIP or email in the background call");
  assert.ok(!JSON.parse(sent[0]).tools.some(t => t.name === "search_products"), "no search tools there");
});

test("the first round of searches is done by code: in the first message, products remembered, a failed part skipped", async () => {
  const { db, ctx, session, calls, events } = setup({ failQuery: "watch" });
  const block = await preSearch(ctx);
  assert.ok(block.startsWith("<pre_search>"));
  assert.equal((block.match(/<search_products /g) ?? []).length, 1, "the watch search failed and is left out; the gaming one is in");
  assert.match(block, /<get_trending_gifts>/);
  assert.match(block, /<get_product_details item_ids="\d+,\d+">/, "the two leading candidates of the interest that worked (RR-4)");
  assert.match(block, /Already looked at in detail \(any of these can be the top pick as it is\): \d+ "Product \d+ gaming"; \d+ "Product \d+ gaming"\./);
  assert.match(block, /<get_reviews item_id="\d+">/);
  assert.ok(ctx.products.size >= 10, "found products are remembered for the checks");
  const lead = block.match(/<get_product_details item_ids="(\d+),\d+">/)[1];
  assert.ok(ctx.detailed.has(lead), "the lead counts as looked at in detail");
  assert.equal(ctx.walmartCalls, calls.filter(c => c[0] !== "search" || !c[1].toLowerCase().includes("watch")).length, "every Walmart call counts against the run's limit");
  assert.ok(events.some(e => e.type === "search") && events.some(e => e.type === "trends") && events.some(e => e.type === "details"), "progress still goes to the page");
  const first = withPreSearch(buildFirstMessage(db, session), block);
  assert.ok(first.endsWith("Please recommend gifts now."));
  assert.ok(first.indexOf("<pre_search>") > first.indexOf("<brief>"));
  assert.ok(!first.includes("Alexandra") && !first.includes("94704") && !first.includes("shopper@example.com"), "no name, ZIP or email");
  // Everything failing: nothing to add, the model searches by itself.
  const none = setup({ failQuery: "gift" });
  assert.equal(await preSearch(none.ctx), null);
});

test("the streamed presentation is cut into entries, top pick first, and a pick that fails a check is never sent", async () => {
  const entries = [];
  const reader = new PresentationStream((section, value, index) => entries.push([section, index, value.item_id ?? value.title]));
  const text = JSON.stringify({ change_note: "x", top_pick: { item_id: "1", headline: "h \"quoted\" {x}", reason: "r" }, alternatives: [{ item_id: "2", reason: "a, b" }, { item_id: "3", reason: "c" }],
    bundles: [{ title: "T1", item_ids: ["4", "5"], reason: "r" }], reserve_singles: ["6"], reserve_bundles: [{ title: "R", item_ids: ["7", "8"] }] });
  for (let i = 0; i < text.length; i += 3) reader.push(text.slice(i, i + 3));
  assert.deepEqual(entries, [["top", 0, "1"], ["alt", 0, "2"], ["alt", 1, "3"], ["bundle", 0, "T1"]], "the reserve is not sent");

  const { ctx, session } = setup();
  ctx.remember([product(1), product(2), product(3, { name: "Gaming Headset Pro" }), product(4, { price: 80 }), product(5), product(6), product(7), product(8), product(9)], true);
  const partials = [];
  const first = { top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
    alternatives: [{ item_id: "2", reason: "Another good one." }, { item_id: "3", reason: "An excluded headset." }, { item_id: "4", reason: "Over the budget." }, { item_id: "5", reason: "A fine one." }],
    bundles: [{ title: "Desk set", item_ids: ["6", "7"], reason: "Two things for his desk." }] };
  const client = streamingClient([present("p1", first), { content: [{ type: "text", text: "Here you go." }], stop_reason: "end_turn" }]);
  const timing = { turns: [] };
  const result = await runAgent({ ctx, client, model: "m", effort: "low", userContent: buildFirstMessage(ctx.db, session), stopAfterPresent: true, stream: true,
    onPartial: p => partials.push(JSON.parse(JSON.stringify({ top: p.topPick?.product.id ?? null, alts: p.alternatives.map(a => a.product.id), bundles: p.bundles.map(b => b.title) }))), timing });
  assert.deepEqual(partials[0], { top: "1", alts: [], bundles: [] }, "the top pick goes out first, alone");
  assert.deepEqual(partials.map(p => p.alts.join()), ["", "2", "2,5", "2,5"]);
  assert.ok(!partials.some(p => p.alts.includes("3") || p.alts.includes("4")), "the excluded and the over-budget pick were never sent");
  assert.ok(client.seen.some(e => e.delta?.type === "input_json_delta"));
  assert.equal(client.requests[0].tools.find(t => t.name === "present_recommendations").eager_input_streaming, true);
  // RR-4: the first presentation is repaired, not sent back: the two bad picks are dropped, the rules fill their places.
  assert.equal(client.requests.length, 1, "no second presentation");
  const alts = result.presented.alternatives;
  assert.deepEqual(alts.slice(0, 2).map(a => a.product.id), ["2", "5"], "what was shown stays, in order");
  assert.ok(alts.slice(2).every(a => a.origin === "rules"), "the rest is rule-made and marked so");
  assert.ok(!alts.some(a => ["3", "4"].includes(a.product.id)), "the excluded and the over-budget pick stay out");
  assert.equal(timing.turns.length, 1);
  assert.ok(timing.turns.every(t => Number.isInteger(t.ms) && t.outputTokens === 5));
});

test("timing is kept with the chat's usage as numbers only, the latest ten runs", () => {
  const { db, session } = setup();
  for (let i = 0; i < 12; i++) recordTiming(db, session.id, { kind: "first", preSearchMs: i, turns: [{ ms: 5, outputTokens: 1, tools: ["search_products"] }], firstPartialMs: 9, totalMs: 20 });
  const usage = JSON.parse(db.prepare("SELECT usage_json FROM gift_sessions WHERE id = ?").get(session.id).usage_json);
  assert.equal(usage.timing.length, 10);
  assert.equal(usage.timing[0].preSearchMs, 2);
});

// ---- RR-4: the first presentation is repaired, not sent back
const present1 = (ctx, input) => runTool(ctx, "present_recommendations", input).then(r => JSON.parse(r.content));
const PRODUCTS = () => [product(1, { rating: 4.9, reviews: 900 }), product(2, { rating: 4.8, reviews: 800 }), product(3, { rating: 4.2, reviews: 50 }), product(4), product(5), product(6), product(7), product(8),
  product(9), product(10), product(11), product(12), product(13, { price: 80 }), product(14, { name: "Gaming Headset Pro" }), product(15), product(16)];
const basic = over => ({ top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget nicely." },
  alternatives: [{ item_id: "2", reason: "A strong second choice for his gaming." }, { item_id: "3", reason: "Another good one for him." }, { item_id: "4", reason: "A third good one for his setup." }],
  bundles: [{ title: "Desk set", item_ids: ["5", "6"], reason: "Two things for his desk." }, { title: "Small set", item_ids: ["7", "8"], reason: "Two more small things." }], ...over });

test("RR-4: a top pick not yet looked at in detail is looked up by the server and accepted", async () => {
  const { ctx, calls } = setup();
  ctx.remember(PRODUCTS());  // found, but none looked at in detail
  const r = await present1(ctx, basic());
  assert.equal(r.shown, true);
  assert.equal(ctx.result.presented.topPick.product.id, "1");
  assert.ok(ctx.detailed.has("1"));
  assert.deepEqual(calls.filter(c => c[0] === "lookup").map(c => c[1]), ["1,2,3,4"], "one call: the top pick and the alternatives without details");
  assert.equal(ctx.presentFailures, 0);
});

test("RR-4: details that show the top pick cannot be bought, or cannot be fetched, put the best-rated detailed alternative first", async () => {
  // The item lookup no longer returns the top pick, which this chat holds from a search. Since step 34 (L-6) that does not
  // remove it: the lookup is often wrong where search and walmart.com agree, so the top pick stands, with its search data.
  const a = setup({ lookup: "missing" });
  a.ctx.remember(PRODUCTS());
  assert.equal((await present1(a.ctx, basic())).shown, true);
  const pa = a.ctx.result.presented;
  assert.equal(pa.topPick.product.id, "1");
  assert.ok(!a.ctx.unavailable?.has("1"), "not marked unavailable");
  // The lookup fails: the top pick has no details, so the best-rated alternative that has them leads, and it stays in as an alternative.
  const b = setup({ lookup: "error" });
  b.ctx.remember(PRODUCTS());
  b.ctx.remember([product(3, { rating: 4.2, reviews: 50 }), product(4)], true);
  assert.equal((await present1(b.ctx, basic())).shown, true);
  const pb = b.ctx.result.presented;
  assert.equal(pb.topPick.product.id, "4", "of the alternatives with details (3 and 4), the better rated");
  assert.equal(pb.alternatives[0].product.id, "1", "the old top pick becomes an alternative");
  assert.ok(pb.topPick.promoted);
});

test("RR-4: a top bundle holding the top pick gives way, loses the item, or is dropped and made up by the rules", async () => {
  // Another bundle without it: that one leads.
  const a = setup(); a.ctx.remember(PRODUCTS(), true);
  await present1(a.ctx, basic({ bundles: [{ title: "With top", item_ids: ["1", "5"], reason: "Holds the top pick." }, { title: "Small set", item_ids: ["7", "8"], reason: "Two more small things." }] }));
  assert.equal(a.ctx.result.presented.bundles[0].title, "Small set");
  // The only bundle holds it and has three items: the item leaves, the title and reason say what is left.
  const b = setup(); b.ctx.remember(PRODUCTS(), true);
  await present1(b.ctx, basic({ bundles: [{ title: "With top", item_ids: ["1", "5", "6"], reason: "Holds the top pick." }] }));
  const top = b.ctx.result.presented.bundles[0];
  assert.deepEqual(top.items.map(p => p.id), ["5", "6"]);
  assert.equal(top.origin, "rules");
  assert.notEqual(top.reason, "Holds the top pick.");
  // Two items: dropped, and the rules make up the bundles.
  const c = setup(); c.ctx.remember(PRODUCTS(), true);
  const r = await present1(c.ctx, basic({ bundles: [{ title: "With top", item_ids: ["1", "5"], reason: "Holds the top pick." }] }));
  assert.equal(r.shown, true);
  assert.ok(r.dropped.some(d => d.includes("bundles[0]")));
  const bundles = c.ctx.result.presented.bundles;
  assert.ok(bundles.length >= 1 && bundles.every(b => b.origin === "rules" && !b.items.some(p => p.id === "1")));
});

test("RR-4: entries that break a rule are dropped, not the whole set; the rules fill the gap, marked; no rule gives way", async () => {
  const { ctx } = setup(); ctx.remember(PRODUCTS(), true);
  const r = await present1(ctx, basic({
    alternatives: [{ item_id: "2", reason: "A strong second choice for his gaming." }, { item_id: "13", reason: "Over the budget." }, { item_id: "14", reason: "An excluded headset." },
      { item_id: "2", reason: "Listed twice." }, { item_id: "4", reason: "short" }, { item_id: "999", reason: "Not from this chat." }],
    bundles: [{ title: "Too many", item_ids: ["5", "6", "7", "8", "9"], reason: "Five items." }, { title: "Desk set", item_ids: ["10", "11"], reason: "Two things for his desk." },
      { title: "Reuses", item_ids: ["11", "12"], reason: "Shares an item." }, { title: "Over", item_ids: ["13", "12"], reason: "Over budget." }]
  }));
  assert.equal(r.shown, true, "shown, not sent back");
  assert.ok(r.dropped.length >= 7, "each dropped entry is noted for the model");
  const p = ctx.result.presented;
  assert.equal(p.alternatives[0].product.id, "2");
  assert.ok(p.alternatives.length >= 3 && p.alternatives.slice(1).every(a => a.origin === "rules"), "the gap is made up by the rules, marked");
  assert.equal(p.bundles[0].title, "Desk set");
  const all = [p.topPick.product, ...p.alternatives.map(a => a.product), ...p.bundles.flatMap(b => b.items)];
  assert.ok(all.every(x => x.price <= 50), "nothing over budget");
  assert.ok(!all.some(x => x.id === "14" || /headset/i.test(x.name)), "nothing excluded");
  assert.ok(!all.some(x => x.id === "999"));
  assert.ok(p.bundles.every(b => b.total <= 50 && b.items.length >= 2 && b.items.length <= 4));
  const ids = p.bundles.flatMap(b => b.items.map(x => x.id));
  assert.equal(new Set(ids).size, ids.length, "no item in two bundles");
  assert.equal(new Set(p.alternatives.map(a => a.product.id)).size, p.alternatives.length, "no duplicate alternatives");
});

test("RR-4: only what cannot be repaired is sent back", async () => {
  // No top pick and no alternative with details and a full reason to promote.
  const a = setup({ lookup: "error" }); a.ctx.remember(PRODUCTS());
  const r = await present1(a.ctx, basic({ alternatives: [{ item_id: "2", reason: "Short one ok." }, { item_id: "3", reason: "Another one." }] }));
  assert.match(r.error, /Not shown yet/);
  assert.ok(r.problems.some(p => p.includes("No top_pick could be used")));
  assert.equal(a.ctx.result.presented, null);
  // A top pick but nothing the rules can add when the alternatives fail: sent back.
  const b = setup(); b.ctx.remember([product(1, { rating: 4.9, reviews: 900 }), product(13, { price: 80 }), product(14, { name: "Gaming Headset Pro" })], true);
  const r2 = await present1(b.ctx, basic({ alternatives: [{ item_id: "13", reason: "Over the budget." }, { item_id: "14", reason: "An excluded headset." }], bundles: [] }));
  assert.match(r2.error, /Not shown yet/);
  assert.ok(r2.problems.some(p => p.includes("Fewer than two usable alternatives")));
});

test("RR-4: after the pre-search, one more round of tools, then the request to present now (forced on Haiku 5.5 only)", async () => {
  for (const model of ["claude-haiku-5-5", "claude-opus-5-5"]) {
    const { ctx, session } = setup();
    ctx.remember(Array.from({ length: 12 }, (_, i) => product(i + 1)), true);
    const requests = [];
    const script = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "s1", name: "search_products", input: { query: "more gaming" } }] },
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "p1", name: "present_recommendations", input: basic() }] }
    ];
    const client = { messages: { create: async params => { requests.push(JSON.parse(JSON.stringify(params))); return { ...script.shift(), usage: { input_tokens: 1, output_tokens: 1 } }; } } };
    const result = await runAgent({ ctx, client, model, effort: "low", userContent: buildFirstMessage(ctx.db, session), stopAfterPresent: true, preSearched: true });
    assert.ok(result.presented);
    const after = requests[1].messages.at(-1).content;
    assert.equal(after.at(-1).type, "text");
    assert.match(after.at(-1).text, /Present your recommendations now/);
    assert.ok(after.slice(0, -1).every(b => b.type === "tool_result"), "tool results first, then the request");
    if (model === "claude-haiku-5-5") assert.deepEqual(requests[1].tool_choice, { type: "tool", name: "present_recommendations" });
    else assert.equal(requests[1].tool_choice, undefined, "models that refuse a forced tool get only the words");
    assert.deepEqual(requests[1].thinking, { type: "adaptive" }, "the thinking setting stays as it was");
    assert.equal(requests[0].tool_choice, undefined, "the first request is free");
  }
});
