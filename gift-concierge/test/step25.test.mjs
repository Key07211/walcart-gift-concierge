// Step 25: when a search finds nothing. All with a fake Walmart; no Claude calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { validateAnswers } from "../server/brief.mjs";
import { createRunContext } from "../server/tools.mjs";
import { rulesSelection } from "../server/agent.mjs";
import { applyAdjustment, RESCUE_LINES, rescueSelection } from "../server/rescue.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { WalmartError } from "../server/walmart.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const limits = { agentTurns: 8, walmartCallsPerRun: 12, runSeconds: 45 };
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const wait = ms => new Promise(r => setTimeout(r, ms));

let nextId = 5000;
const item = (name, price, over = {}) => {
  const id = String(nextId++);
  return { id, name: `${name} ${id}`, brand: "Brand", price, wasPrice: null, rating: 4.5, reviews: 200, image: "https://i5.walmartimages.com/x.jpg",
    thumbnail: "https://i5.walmartimages.com/x.jpg", categoryPath: "Jewelry/Watches", category: "Watches", categoryId: "1", url: `https://www.walmart.com/ip/${id}`,
    addToCartUrl: "", seller: null, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [], description: "", ...over };
};
/** A Walmart stand-in: each query has its own products; the price range is enforced as the real client does. */
function fakeWalmart(table = {}, { fail = null } = {}) {
  const calls = [];
  return {
    configured: false, calls,
    async search({ query, maxPrice, minPrice, sort }) {
      calls.push({ query, maxPrice, sort });
      if (fail) throw new WalmartError(fail, "down");
      const low = minPrice ?? 0, high = maxPrice ?? Infinity;
      return { products: (table[query] ?? []).filter(p => p.price <= high && p.price >= low), cached: false };
    },
    async lookup() { return { products: [] }; }
  };
}

const BRIEF = { relationship: "Friend", age: 30, occasion: "Birthday", interests: ["Fashion & accessories/Watches"], budget: 25, gift_type: "Either",
  delivery_zip: "94704", delivery_deadline: inDays(30) };
function chat(walmart, extra = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const { answers, errors } = validateAnswers(questionnaire, { ...BRIEF, ...extra });
  assert.deepEqual(errors, {});
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(userId, JSON.stringify(answers)).lastInsertRowid);
  const session = { id, userId, recipientId: null, answers, useCard: true, freshMode: false };
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: [], session, limits });
  return { db, ctx, id };
}
/** The plain rule-based search first (as the server does), then the rescue. */
async function rescue(walmart, extra = {}, options = {}) {
  const c = chat(walmart, extra);
  if (options.before) options.before(c);
  const plain = await rulesSelection(c.ctx);
  assert.equal(plain, null, "the plain search found nothing");
  const out = await rescueSelection(c.ctx, { questionnaire, research, trends: [], day: inDays(0), ...options });
  return { ...c, out, singles: out.presented ? [out.presented.topPick, ...out.presented.alternatives].filter(Boolean) : [] };
}

test("layer 1: broader words for the same interest rescue it, and the line says what was widened", async () => {
  const walmart = fakeWalmart({ watches: [item("Analog watch", 19), item("Sport watch", 22), item("Field watch", 15), item("Dress watch", 24)] });
  const { out, singles } = await rescue(walmart);
  assert.ok(out.presented, "a set is shown");
  assert.ok(singles.length >= 3, "a top pick and at least two alternatives");
  assert.ok(singles.every(s => s.product.price <= 25 && !s.overBudget));
  assert.equal(out.note, "I'm sorry, I couldn't find quite the right match for watches under $25, so I looked a little wider across fashion accessories. I hope one of these feels close.");
  assert.equal(out.ui, null);
  assert.ok(walmart.calls.some(c => c.query === "watches"), "the interest's own word was searched");
});

test("layer 1: neighbouring interests rescue it when broader words do not", async () => {
  const walmart = fakeWalmart({
    "shoes fashion accessories gift": [item("Canvas shoes", 20), item("Slip-on shoes", 18)],
    "bags fashion accessories gift": [item("Tote bag", 16), item("Crossbody bag", 21)]
  });
  const { out, singles } = await rescue(walmart);
  assert.ok(out.presented);
  assert.ok(singles.length >= 3);
  assert.match(out.note, /^I'm sorry, I couldn't find quite the right match for watches under \$25, so I looked a little wider, to shoes and bags\. I hope one of these feels close\.$/);
});

test("layer 1: only over-budget items exist: the closest, at most 20% over, each flagged, and the line says so", async () => {
  const walmart = fakeWalmart({ "watches fashion accessories gift": [item("Chronograph watch", 27.5), item("Steel watch", 29.99), item("Gold watch", 40)] });
  const { out, singles } = await rescue(walmart);
  assert.ok(out.presented);
  assert.deepEqual(singles.map(s => s.product.price).sort(), [27.5, 29.99]);
  assert.ok(singles.every(s => s.overBudget === true && s.product.price <= 25 * 1.2), "flagged and within 20%");
  assert.ok(!singles.some(s => s.product.price === 40), "never more than 20% over");
  assert.match(out.note, /a little wider, to a few gifts just over budget\. I hope one of these feels close\.$/);
  assert.ok(out.presented.bundles.every(b => b.total <= 25), "bundles never bend the budget");
});

test("layer 2: nothing at all: the reason and the buttons, for each of the four reasons", async () => {
  // Nothing came back at all.
  let r = await rescue(fakeWalmart());
  assert.equal(r.out.presented, null);
  assert.equal(r.out.note, RESCUE_LINES.nothing);
  assert.equal(r.out.ui.reason, "interest");
  assert.equal(r.out.ui.detail, "Nothing turned up for watches under $25.");
  assert.deepEqual(r.out.ui.buttons.map(b => b.label), ["Try Streetwear", "Try Shoes", "Surprise me"]);

  // Everything was over the budget (more than 20%): Raise budget to the next $5 above the cheapest near match.
  r = await rescue(fakeWalmart({ "watches fashion accessories gift": [item("Smart watch", 41.2), item("Titanium watch", 48)] }));
  assert.equal(r.out.ui.reason, "budget");
  assert.match(r.out.ui.detail, /start at \$41\.20, above your \$25 budget/);
  assert.deepEqual(r.out.ui.buttons, [{ label: "Raise budget to $45", action: "budget", value: 45 }, { label: "Try Streetwear", action: "interest", value: "Fashion & accessories/Streetwear" }, { label: "Surprise me", action: "surprise" }]);

  // Everything was removed by an exclusion.
  const leather = { "watches fashion accessories gift": [item("Leather strap watch", 20), item("Leather band watch", 22)] };
  r = await rescue(fakeWalmart(leather), { exclusions: "leather" });
  assert.equal(r.out.ui.reason, "exclusion");
  assert.match(r.out.ui.detail, /matched "leather", which you asked me to leave out/);
  assert.ok(r.out.ui.buttons.some(b => b.label === 'Remove "leather"' && b.action === "exclusion" && b.value === "leather"));
  assert.ok(r.out.ui.buttons.length <= 4);

  // A mix: something excluded, something over the budget.
  r = await rescue(fakeWalmart({ "watches fashion accessories gift": [item("Leather strap watch", 20), item("Smart watch", 44)] }), { exclusions: "leather" });
  assert.equal(r.out.ui.reason, "general");
  assert.ok(r.out.ui.buttons.some(b => b.label === "Raise budget to $45"));
  assert.ok(!r.out.ui.buttons.some(b => b.action === "exclusion"), "Remove only when an exclusion did the blocking");

  // The raise is never more than double the budget.
  r = await rescue(fakeWalmart({ "watches fashion accessories gift": [item("Smart watch", 49.5)] }), { budget: 25 });
  assert.equal(r.out.ui.buttons[0].value, 50);
});

test("layer 3: the second time in one chat (or Surprise me) goes to the safety net, flagged when over budget", async () => {
  const table = { "birthday gift": [item("Birthday mug", 12), item("Birthday candle set", 18), item("Party game", 22)] };
  const r = await rescue(fakeWalmart(table), {}, { before: ({ db, id }) => db.prepare("INSERT INTO messages (session_id, role, content_json, display_text, ui_json) VALUES (?, 'assistant', '\"\"', 'x', ?)").run(id, JSON.stringify({ kind: "stuck", reason: "interest" })) });
  assert.ok(r.out.presented, "not asked again: gifts are shown");
  assert.equal(r.out.note, "I'm really sorry to keep you waiting. So you're not left empty-handed, here are some well-loved gifts for a birthday.");
  assert.ok(r.singles.every(s => s.product.price <= 25));

  // Surprise me skips the widening and goes straight there.
  const w = fakeWalmart(table), c = chat(w);
  const out = await rescueSelection(c.ctx, { questionnaire, research, trends: [], day: inDays(0), surprise: true });
  assert.ok(out.presented);
  assert.ok(!w.calls.some(x => x.query === "watches"), "no widening searches");

  // Nothing within budget at all: the cheapest found, flagged.
  const pricey = fakeWalmart({ "birthday gift": [item("Birthday hamper", 60), item("Birthday basket", 45)] });
  const c2 = chat(pricey);
  const out2 = await rescueSelection(c2.ctx, { questionnaire, research, trends: [], day: inDays(0), surprise: true });
  assert.ok(out2.presented);
  assert.equal(out2.presented.topPick.product.price, 45);
  assert.equal(out2.presented.topPick.overBudget, true);
});

test("Walmart not answering: one apologetic line and Try again, no advice about the brief", async () => {
  const walmart = fakeWalmart({}, { fail: "WALMART_UNAVAILABLE" });
  const c = chat(walmart);
  assert.equal(await rulesSelection(c.ctx), null);
  const calls = walmart.calls.length;
  const out = await rescueSelection(c.ctx, { questionnaire, research, trends: [], day: inDays(0) });
  assert.equal(out.note, RESCUE_LINES.walmart);
  assert.deepEqual(out.ui, { kind: "stuck", reason: "walmart", buttons: [{ label: "Try again", action: "retry" }] });
  assert.equal(walmart.calls.length, calls, "no more searches once every search failed");
  assert.doesNotMatch(out.note, /budget|interest/i);

  const limit = fakeWalmart({}, { fail: "WALMART_DAILY_LIMIT" }), c2 = chat(limit);
  await rulesSelection(c2.ctx);
  assert.equal((await rescueSelection(c2.ctx, { questionnaire, research })).ui.reason, "walmart");
});

test("a tapped button changes the brief: budget, interest, exclusion; anything else is refused", () => {
  const answers = { ...BRIEF, exclusions: "leather, digital watch" };
  assert.deepEqual(applyAdjustment(answers, questionnaire, { action: "budget", value: 45 }).answers.budget, 45);
  assert.ok(applyAdjustment(answers, questionnaire, { action: "budget", value: 80 }).error, "never more than double");
  assert.ok(applyAdjustment(answers, questionnaire, { action: "budget", value: 20 }).error, "only up");
  const tried = applyAdjustment(answers, questionnaire, { action: "interest", value: "Fashion & accessories/Shoes" });
  assert.deepEqual(tried.answers.interests, ["Fashion & accessories/Shoes", "Fashion & accessories/Watches"]);
  assert.equal(tried.label, "Try Shoes");
  assert.ok(applyAdjustment(answers, questionnaire, { action: "interest", value: "Nope/Nothing" }).error);
  const removed = applyAdjustment(answers, questionnaire, { action: "exclusion", value: "leather" });
  assert.equal(removed.answers.exclusions, "digital watch");
  assert.equal(removed.label, 'Remove "leather"');
  assert.ok(applyAdjustment(answers, questionnaire, { action: "exclusion", value: "plastic" }).error);
  assert.ok(applyAdjustment(answers, questionnaire, { action: "delete" }).error);
});

async function serve(walmart) {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart, client: null, momentum: {}, research, questionnaire, settings: config, trendTable: [], snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Riley" }) });
  const { user } = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const idle = async id => { for (let i = 0; i < 200; i++) { const { body } = await call(`/api/sessions/${id}`); if (!body.session.running) return body.session; await wait(20); } throw new Error("still running"); };
  const { answers } = validateAnswers(questionnaire, BRIEF);
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'ready')").run(user.id, JSON.stringify(answers)).lastInsertRowid);
  return { db, server, call, idle, id };
}

test("in the app: an empty search leaves the chat ready with its buttons; a tap changes the brief, shows as the shopper's line and reruns", async () => {
  const walmart = fakeWalmart({ "watches fashion accessories gift": [item("Smart watch", 41.2), item("Titanium watch", 44), item("Field watch", 43), item("Pilot watch", 42)] });
  const { db, server, call, idle, id } = await serve(walmart);
  try {
    assert.equal((await call(`/api/sessions/${id}/adjust`, { action: "retry" })).status, 202);
    let s = await idle(id);
    assert.equal(s.status, "ready", "never left in error by an empty search");
    assert.equal(s.recommendations, null);
    const stuck = s.thread.at(-1);
    assert.equal(stuck.text, RESCUE_LINES.nothing);
    assert.equal(stuck.ui.kind, "stuck");
    assert.equal(stuck.ui.buttons[0].label, "Raise budget to $45");
    assert.equal(s.thread.at(-2).text, "Try again", "the tap shows as the shopper's line");

    assert.equal((await call(`/api/sessions/${id}/adjust`, { action: "budget", value: 500 })).status, 400);
    assert.equal((await call(`/api/sessions/${id}/adjust`, { action: "budget", value: 45 })).status, 202);
    s = await idle(id);
    assert.equal(s.answers.budget, 45, "the brief changed");
    assert.ok(s.thread.some(m => m.role === "user" && m.text === "Raise budget to $45"));
    assert.ok(s.recommendations?.topPick, "the search ran again and found gifts");
    assert.equal(s.status, "ready");
  } finally { server.close(); }
});

test("in the app: a widened set comes after its line, flagged items reach the page, and Surprise me needs no agent", async () => {
  const walmart = fakeWalmart({ "watches fashion accessories gift": [item("Chronograph watch", 27.5), item("Steel watch", 29.99)],
    "birthday gift": [item("Birthday mug", 12), item("Party game", 22)] });
  const { server, call, idle, id } = await serve(walmart);
  try {
    await call(`/api/sessions/${id}/adjust`, { action: "retry" });
    let s = await idle(id);
    const line = s.thread.findIndex(m => m.text?.startsWith("I'm sorry, I couldn't find quite the right match"));
    const set = s.thread.findIndex(m => m.ui?.kind === "results");
    assert.ok(line >= 0 && set > line, "the line introduces the set");
    assert.ok([s.recommendations.topPick, ...s.recommendations.alternatives].every(a => a.overBudget === true));
    await call(`/api/sessions/${id}/adjust`, { action: "surprise" });
    s = await idle(id);
    assert.equal(s.thread.filter(m => m.role === "user").at(-1).text, "Surprise me");
    assert.match(s.thread.filter(m => m.role === "assistant" && m.text).at(-1).text, /^I'm really sorry to keep you waiting/);
    assert.ok(s.recommendations.topPick.product.price <= 25);
  } finally { server.close(); }
});

test("in the app: Walmart down gives the Try again line and keeps the brief; the session is not left in error", async () => {
  const { server, call, idle, id } = await serve(fakeWalmart({}, { fail: "WALMART_UNAVAILABLE" }));
  try {
    await call(`/api/sessions/${id}/adjust`, { action: "retry" });
    const s = await idle(id);
    assert.equal(s.status, "ready");
    assert.equal(s.thread.at(-1).text, RESCUE_LINES.walmart);
    assert.deepEqual(s.thread.at(-1).ui.buttons, [{ label: "Try again", action: "retry" }]);
    assert.equal(s.answers.budget, 25);
  } finally { server.close(); }
});
