import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { modelBrief, validateAnswers } from "../server/brief.mjs";
import { buildFirstMessage, rulesSelection, runAgent } from "../server/agent.mjs";
import { createRunContext, validatePresentation } from "../server/tools.mjs";
import { addEntry, applyChanges, listEntries } from "../server/cards.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const limits = { agentTurns: 8, walmartCallsPerRun: 12, runSeconds: 45 };
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const product = (id, over = {}) => ({
  id: String(id), name: `Product ${id}`, brand: `Brand ${id}`, price: 20, wasPrice: null, rating: 4.5, reviews: 100,
  image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg", categoryPath: "Video Games/Gaming Accessories",
  category: `Games ${id}`, categoryId: "1_2", url: `https://www.walmart.com/ip/${id}`, addToCartUrl: "", seller: null, soldByWalmart: true, inStores: true, twoDay: false, preOrder: false,
  flags: [], description: "Nice.", ...over
});

function setup(answerOverrides = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Tester')").run().lastInsertRowid);
  const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship) VALUES (?, 'Alex', 'Partner')").run(userId).lastInsertRowid);
  const { answers, errors } = validateAnswers(questionnaire, {
    relationship: "Partner", recipient_name: "Alex", age: 22, gender: "Male", occasion: "Birthday",
    interests: ["Gaming/Accessories", "Fashion & accessories/Watches"], preferences: "Loves gaming.", exclusions: "no headsets",
    budget: 50, gift_type: "Individual gift", delivery_zip: "94704", delivery_deadline: inDays(30), ...answerOverrides
  });
  assert.deepEqual(errors, {});
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json) VALUES (?, ?, ?)").run(userId, recipientId, JSON.stringify(answers)).lastInsertRowid);
  const session = { id: sessionId, userId, recipientId, answers, useCard: true, freshMode: false };
  const searches = [];
  const walmart = {
    async search(args) { searches.push(args); return { cached: false, products: [product(1), product(2, { price: 30 }), product(3, { name: "Gaming Headset Pro" }), product(4, { price: 15 }), product(5, { price: 10 })] }; },
    async lookup(ids) { return { cached: false, products: ids.map(id => product(id)) }; },
    async reviews() { return { cached: false, average: 4.5, total: 10, distribution: {}, reviews: [] }; },
    async related() { return { cached: false, products: [product(9)] }; }
  };
  const events = [];
  const ctx = createRunContext({ db, walmart, momentum: { check: async topic => ({ topic, found: false }) }, trendTable: [], session, emit: e => events.push(e), limits });
  return { db, ctx, session, searches, events, userId, recipientId };
}

test("the model never sees the recipient's name or the ZIP", () => {
  const { db, session } = setup();
  const brief = modelBrief(session.answers);
  assert.equal(brief.budget_usd, 50);
  const message = buildFirstMessage(db, session);
  assert.ok(!message.includes("Alex"));
  assert.ok(!message.includes("94704"));
  assert.ok(message.includes("<shopper_notes>"));
});

test("questionnaire validation reports missing and malformed answers", () => {
  const { errors } = validateAnswers(questionnaire, { relationship: "Robot", budget: -5, delivery_zip: "abc" });
  assert.ok(errors.relationship && errors.budget && errors.delivery_zip && errors.occasion);
});

test("present_recommendations rejects invented, over-budget and excluded items", () => {
  const { ctx } = setup();
  ctx.remember([product(1), product(2, { price: 80 }), product(3, { name: "Gaming Headset Pro" }), product(4), product(5), product(6)], true);
  const { errors } = validatePresentation(ctx, {
    top_pick: { item_id: "999", headline: "x", reason: "A long enough reason for the top pick." },
    alternatives: [{ item_id: "2", reason: "Too expensive one." }, { item_id: "3", reason: "Excluded headset." }, { item_id: "4", reason: "A fine alternative." }]
  });
  assert.ok(errors.some(e => e.includes("did not come from a tool result")));
  assert.ok(errors.some(e => e.includes("over the $50.00 budget")));
  assert.ok(errors.some(e => e.includes("asked to avoid")));
});

test("the top pick must have been looked at in detail", () => {
  const { ctx } = setup();
  ctx.remember([product(1), product(4), product(5), product(6)]);
  const input = { top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
    alternatives: [{ item_id: "4", reason: "Another good one." }, { item_id: "5", reason: "Another good one." }, { item_id: "6", reason: "Another good one." }],
    bundles: [{ title: "Small set", item_ids: ["4", "5"], reason: "Two things he would use." }] };
  assert.ok(validatePresentation(ctx, input).errors.some(e => e.includes("get_product_details")));
  ctx.remember([product(1)], true);
  const ok = validatePresentation(ctx, input);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.payload.topPick.product.id, "1");
});

test("a bundle total over budget is rejected, and bundle size is enforced", () => {
  const { ctx } = setup({ gift_type: "Curated bundle", bundle_size: 3 });
  ctx.remember([product(1), product(2, { price: 30 }), product(4, { price: 15 }), product(5, { price: 10 }), product(6), product(7, { price: 12 }), product(8, { price: 9 })], true);
  const singles = { top_pick: { item_id: "6", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
    alternatives: [{ item_id: "2", reason: "Another good one." }, { item_id: "7", reason: "Another good one." }, { item_id: "8", reason: "Another good one." }] };
  const over = validatePresentation(ctx, { ...singles, bundles: [{ title: "Set", item_ids: ["1", "2", "4"], reason: "r" }] });
  assert.ok(over.errors.some(e => e.includes("over the $50.00 budget")));
  const wrongSize = validatePresentation(ctx, { ...singles, bundles: [{ title: "Set", item_ids: ["1", "5"], reason: "r" }] });
  assert.ok(wrongSize.errors.some(e => e.includes("3 items per bundle")));
  const good = validatePresentation(ctx, { ...singles, bundles: [{ title: "Set", item_ids: ["1", "4", "5"], reason: "r" }] });
  assert.deepEqual(good.errors, []);
  assert.equal(good.payload.bundles[0].total, 45);
  assert.equal(good.payload.open, "bundle", "a shopper who asked for a bundle sees the bundle side open");
});

test("both sides are required, and the top bundle may not repeat the top pick", () => {
  const { ctx } = setup({ gift_type: "Either" });
  ctx.remember([product(1), product(4, { price: 15 }), product(5, { price: 10 }), product(6), product(7, { price: 12 })], true);
  const singles = { top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
    alternatives: [{ item_id: "4", reason: "Another good one." }, { item_id: "6", reason: "Another good one." }] };
  assert.ok(validatePresentation(ctx, singles).errors.some(e => e.includes("at least one valid bundle")));
  const repeat = validatePresentation(ctx, { ...singles, bundles: [{ title: "Set", item_ids: ["1", "5"], reason: "r" }] });
  assert.ok(repeat.errors.some(e => e.includes("contains the top_pick")));
  // With a second bundle that differs, the server leads with that one instead of failing.
  const reordered = validatePresentation(ctx, { ...singles, bundles: [{ title: "With top", item_ids: ["1", "5"], reason: "r" }, { title: "Different", item_ids: ["5", "7"], reason: "r" }] });
  assert.deepEqual(reordered.errors, []);
  assert.equal(reordered.payload.bundles[0].title, "Different");
  assert.equal(reordered.payload.open, null, "'Either' opens both sides equally");
});

test("when the gift is needed within a week, marketplace and pre-order items are left out", async () => {
  const { ctx } = setup({ delivery_deadline: inDays(3) });
  ctx.walmart.search = async () => ({ cached: false, products: [product(1), product(2, { soldByWalmart: false }), product(3, { name: "Plain Mug", preOrder: true }), product(4, { inStores: false, twoDay: true })] });
  const { runTool } = await import("../server/tools.mjs");
  const result = JSON.parse((await runTool(ctx, "search_products", { query: "mug" })).content);
  assert.deepEqual(result.products.map(p => p.id), ["1", "4"]);
  assert.ok(result.timing_note.includes("2 result"));
  ctx.remember([product(9, { soldByWalmart: false })], true);
  const { errors } = validatePresentation(ctx, { top_pick: { item_id: "9", headline: "x", reason: "A long enough reason for the top pick." } });
  assert.ok(errors.some(e => e.includes("may not arrive")));
});

test("avoiding a kind of thing is exact: 'digital watch' leaves other watches in, and an entry can be taken back", async () => {
  const { ctx, session } = setup({ exclusions: "no headsets, he has too many" });
  const { runTool } = await import("../server/tools.mjs");
  const { exclusionPhrases, matchesExclusion } = await import("../server/brief.mjs");
  assert.deepEqual(exclusionPhrases(session.answers), [["headsets"], ["too", "many"]]);
  await runTool(ctx, "update_brief", { add_exclusions: ["digital watch"] });
  const phrases = exclusionPhrases(session.answers);
  assert.equal(matchesExclusion(product(1, { name: "Casio Digital Sport Watch" }), phrases), "digital watch");
  assert.equal(matchesExclusion(product(2, { name: "Casio Analog Watch, Black" }), phrases), null);
  assert.equal(matchesExclusion(product(3, { name: "Gaming Headset Pro" }), phrases), "headsets");
  assert.equal(matchesExclusion(product(4, { name: "Many Colors Scarf" }), phrases), null, "stray words from a sentence do not block anything on their own");
  const result = JSON.parse((await runTool(ctx, "update_brief", { remove_exclusions: ["digital watch"] })).content);
  assert.ok(!result.avoid.includes("digital"));
  assert.equal(matchesExclusion(product(1, { name: "Casio Digital Sport Watch" }), exclusionPhrases(session.answers)), null);
});

test("the tool loop runs searches, looks up a top pick it has not seen in detail (step 22, RR-4), and stops once shown", async () => {
  const { db, ctx, searches, events } = setup();
  const requests = [];
  const script = [
    { stop_reason: "tool_use", content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "t1", name: "search_products", input: { query: "gaming controller" } },
      { type: "tool_use", id: "t2", name: "search_products", input: { query: "mens watch", max_price: 500 } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t3", name: "present_recommendations", input: {
      top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
      alternatives: [{ item_id: "2", reason: "A solid second choice." }, { item_id: "4", reason: "A budget pick." }, { item_id: "5", reason: "A small extra." }],
      bundles: [{ title: "Desk extras", item_ids: ["4", "5"], reason: "Two small things for his setup." }] } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t4", name: "get_product_details", input: { item_ids: ["1"] } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t5", name: "present_recommendations", input: {
      top_pick: { item_id: "1", headline: "For gaming", reason: "He loves gaming and this fits the budget." },
      alternatives: [{ item_id: "2", reason: "A solid second choice." }, { item_id: "4", reason: "A budget pick." }, { item_id: "5", reason: "A small extra." }],
      bundles: [{ title: "Desk extras", item_ids: ["4", "5"], reason: "Two small things for his setup." }] } }] }
  ];
  const client = { messages: { create: async params => {
    requests.push(JSON.parse(JSON.stringify(params)));
    return { ...script.shift(), usage: { input_tokens: 100, output_tokens: 20 } };
  } } };

  // Rows from the intake chat and the page's own display rows must not be replayed to the agent.
  db.prepare("INSERT INTO messages (session_id, role, content_json, phase) VALUES (?, 'assistant', ?, 'intake')").run(ctx.session.id, JSON.stringify([{ type: "tool_use", id: "x1", name: "intake_turn", input: {} }]));
  db.prepare("INSERT INTO messages (session_id, role, content_json, display_text, phase) VALUES (?, 'user', '\"\"', 'Partner', 'ui')").run(ctx.session.id);

  const result = await runAgent({ ctx, client, model: "claude-haiku-5-5", effort: "medium", userContent: "brief", stopAfterPresent: true });
  assert.equal(requests[0].messages.length, 1, "the agent's history starts with the brief alone");
  assert.equal(result.presented.version, 1);
  assert.equal(result.presented.topPick.product.id, "1");
  // Step 34 (L-6): the lookup ($20 each in this fake) never replaces the prices search gave ($15 and $10).
  assert.equal(result.presented.bundles[0].total, 25, "the search prices stand after the details lookup");
  assert.equal(result.presented.delivery.urgency, "relaxed");
  const marker = db.prepare("SELECT ui_json FROM messages WHERE session_id = ? AND phase = 'ui' AND ui_json IS NOT NULL").get(ctx.session.id);
  assert.deepEqual(JSON.parse(marker.ui_json), { kind: "results", version: 1 }, "the results are marked in the conversation");
  assert.equal(requests.length, 2, "the first presentation is accepted: the server looked the top pick up itself");
  assert.equal(searches[1].maxPrice, 50, "the price limit is capped at the budget");
  assert.equal(requests[0].model, "claude-haiku-5-5");
  assert.ok(!("temperature" in requests[0]));

  // The excluded headset never reaches the model.
  const firstResults = requests[1].messages.at(-1).content;
  assert.equal(firstResults.length, 2, "both parallel tool results go back in one message");
  assert.ok(!firstResults[0].content.includes("Headset"));
  assert.ok(events.some(e => e.type === "details"), "the details lookup shows in the progress");
  // Thinking blocks are stored and replayed unchanged.
  assert.equal(requests[1].messages[1].content[0].type, "thinking");
  const stored = db.prepare("SELECT role, content_json FROM messages WHERE session_id = ? AND phase = 'main' ORDER BY id").all(ctx.session.id);
  assert.equal(JSON.parse(stored[1].content_json)[0].signature, "sig");
  assert.ok(events.some(e => e.type === "search") && events.some(e => e.type === "checking"));
  const usage = JSON.parse(db.prepare("SELECT usage_json FROM gift_sessions WHERE id = ?").get(ctx.session.id).usage_json);
  assert.equal(usage.input, 200);
});

test("the rule-based fallback fills both sides and respects exclusions", async () => {
  const { ctx } = setup();
  const presented = await rulesSelection(ctx);
  assert.equal(presented.source, "rules");
  assert.ok(presented.topPick);
  assert.ok(presented.alternatives.length >= 2);
  assert.ok(presented.bundles.length >= 1);
  assert.ok(!presented.bundles[0].items.some(p => p.id === presented.topPick.product.id));
  assert.ok(presented.bundles[0].total <= 50);
  const names = [presented.topPick, ...presented.alternatives].map(x => x.product.name);
  assert.ok(!names.some(n => n.includes("Headset")));
});

test("card entries: stated facts apply at once, inferred ones wait, and removal can be undone", () => {
  const { db, userId, recipientId } = setup();
  const applied = applyChanges(db, { userId, recipientId, sessionId: null, changes: [
    { op: "add", section: "dislikes", value: "scented products", source: "shopper_said" },
    { op: "add", section: "likes", value: "wired headsets", source: "inferred" },
    { op: "add", section: "nonsense", value: "x", source: "shopper_said" }] });
  assert.equal(applied[0].status, "active");
  assert.equal(applied[1].status, "pending");
  assert.ok(applied[2].error);
  const removed = applyChanges(db, { userId, recipientId, sessionId: null, changes: [{ op: "remove", entry_id: applied[0].id }] });
  assert.equal(removed[0].op, "remove");
  assert.equal(listEntries(db, userId, recipientId).length, 1);
  assert.ok(addEntry(db, { userId, recipientId, section: "likes", value: "Wired Headsets", source: "shopper_said" }).duplicate);
});
