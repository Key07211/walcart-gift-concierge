import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { missingRequired } from "../server/brief.mjs";
import { applyAnswers, intakeTurn, nextAsk, openIntake, parseFreeText, redact } from "../server/intake.mjs";
import { arrivesInTime, deliveryPlan, occasionDate } from "../server/delivery.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const today = new Date(2026, 11, 6); // 6 December 2026
const quiet = { warn() {} };

function newSession(answers = {}) {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Maya')").run().lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json, status) VALUES (?, ?, 'intake')").run(userId, JSON.stringify(answers)).lastInsertRowid);
  const load = () => ({ id, userId, recipientId: null, answers: JSON.parse(db.prepare("SELECT brief_json FROM gift_sessions WHERE id = ?").get(id).brief_json) });
  const lastAsk = () => db.prepare("SELECT display_text, ui_json FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1").get(id);
  return { db, id, load, lastAsk };
}

test("holiday occasions suggest the day before as the needed-by date", () => {
  assert.equal(occasionDate("Christmas", today).needBy, "2026-12-24");
  assert.equal(occasionDate("Valentine's Day", today).needBy, "2027-02-13");
  assert.equal(occasionDate("Mother's Day", today).date, "2027-05-09");
  assert.equal(occasionDate("Father's Day", today).date, "2027-06-20");
  assert.equal(occasionDate("Christmas", new Date(2026, 11, 26)).date, "2027-12-25");
  assert.equal(occasionDate("Birthday", today), null);
});

test("the time left decides how strict the search is", () => {
  assert.equal(deliveryPlan({ delivery_deadline: "2026-12-24" }, today).urgency, "relaxed");
  assert.equal(deliveryPlan({ delivery_deadline: "2026-12-18" }, today).urgency, "soon");
  const rush = deliveryPlan({ delivery_deadline: "2026-12-10" }, today);
  assert.deepEqual([rush.daysLeft, rush.urgency], [4, "rush"]);
  assert.equal(deliveryPlan({ delivery_deadline: "Flexible" }, today).urgency, "flexible");
  assert.equal(arrivesInTime({ soldByWalmart: false, inStores: true }, "rush"), false);
  assert.equal(arrivesInTime({ soldByWalmart: true, inStores: false, twoDay: false }, "rush"), false);
  assert.equal(arrivesInTime({ soldByWalmart: true, inStores: true }, "rush"), true);
  assert.equal(arrivesInTime({ soldByWalmart: false, preOrder: false }, "soon"), true);
  assert.equal(arrivesInTime({ preOrder: true }, "soon"), false);
});

test("one sentence can fill several answers", () => {
  const got = parseFreeText(questionnaire, "My boyfriend's birthday. He's 22, into streetwear and watches, around $50. No headsets, he has too many.", { today });
  assert.equal(got.relationship, "Partner");
  assert.equal(got.occasion, "Birthday");
  assert.equal(got.age, 22);
  assert.equal(got.gender, "Male");
  assert.equal(got.budget, 50);
  assert.equal(got.exclusions, "headsets");
  assert.deepEqual(got.interests.sort(), ["Fashion & accessories/Streetwear", "Fashion & accessories/Watches"]);
  assert.ok(!("delivery_zip" in got));
});

test("dates, ZIP codes and gift types are read when they are asked for", () => {
  const a = parseFreeText(questionnaire, "by Dec 20, zip 94704", { pending: ["delivery_deadline", "delivery_zip"], today });
  assert.deepEqual([a.delivery_deadline, a.delivery_zip], ["2026-12-20", "94704"]);
  assert.equal(parseFreeText(questionnaire, "no rush", { today }).delivery_deadline, "Flexible");
  assert.equal(parseFreeText(questionnaire, "94704", { pending: ["delivery_zip"], today }).delivery_zip, "94704");
  assert.equal(parseFreeText(questionnaire, "75", { pending: ["budget", "gift_type"], today }).budget, 75);
  assert.ok(!("delivery_zip" in parseFreeText(questionnaire, "my budget is $10000", { today })));
  const b = parseFreeText(questionnaire, "a bundle with 5 items please", { today });
  assert.deepEqual([b.gift_type, b.bundle_size], ["Curated bundle", 5]);
  assert.equal(parseFreeText(questionnaire, "January 3", { today }).delivery_deadline, "2027-01-03");
});

test("names, ZIP codes and contact details are removed before text goes to the model", () => {
  const out = redact("It's for Alex, my friend named Jordan, zip 94704, email a@b.co, under $10000", ["Alex"]);
  assert.ok(!out.includes("Alex") && !out.includes("Jordan") && !out.includes("94704") && !out.includes("a@b.co"));
  assert.ok(out.includes("$10000"), "an amount of money is not mistaken for a ZIP code");
});

test("invalid answers are dropped and reported without losing the rest", () => {
  const { answers, errors, accepted } = applyAnswers(questionnaire, { relationship: "Friend" }, { occasion: "Birthday", delivery_zip: "12", budget: -4, delivery_deadline: "2020-01-01" }, { today });
  assert.equal(answers.occasion, "Birthday");
  assert.equal(answers.relationship, "Friend");
  assert.deepEqual(Object.keys(errors).sort(), ["budget", "delivery_deadline", "delivery_zip"]);
  assert.deepEqual(accepted, ["occasion"]);
});

test("the scripted chat asks in four steps and finishes when every required answer is in", async () => {
  const { db, load, lastAsk } = newSession({});
  const opened = openIntake({ db, session: load(), questionnaire, userName: "Maya", today });
  assert.equal(opened.complete, false);
  assert.ok(lastAsk().display_text.startsWith("Hi Maya!"));
  assert.deepEqual(JSON.parse(lastAsk().ui_json).fields.map(f => f.id), ["relationship", "occasion", "recipient_name"]);

  const turn = (text, formAnswers) => intakeTurn({ db, session: load(), questionnaire, text, formAnswers, userName: "Maya", today, log: quiet });
  let r = await turn("", { relationship: "Partner", occasion: "Christmas", recipient_name: "Alex" });
  assert.equal(r.complete, false);
  assert.ok(lastAsk().display_text.startsWith("Christmas gifts are a joy to pick."), "the occasion is celebrated when it first comes up");
  assert.deepEqual(JSON.parse(lastAsk().ui_json).fields.map(f => f.id), ["interests", "age", "gender", "exclusions"]);

  r = await turn("He's 22 and loves gaming and coffee. No headsets.");
  assert.equal(r.answers.age, 22);
  assert.ok(r.answers.interests.includes("Gaming") && r.answers.interests.includes("Food & drinks/Coffee"));
  assert.equal(r.answers.exclusions, "headsets");
  let fields = JSON.parse(lastAsk().ui_json).fields;
  assert.deepEqual(fields.map(f => f.id), ["budget", "gift_type", "bundle_size"]);

  r = await turn("", { budget: 50, gift_type: "Either" });
  fields = JSON.parse(lastAsk().ui_json).fields;
  assert.deepEqual(fields.map(f => f.id), ["delivery_deadline", "delivery_zip"]);
  assert.deepEqual(fields[0].suggestions.Christmas, { value: "2026-12-24", label: "By December 24" });
  assert.equal(fields[1].private, true);

  r = await turn("", { delivery_deadline: "2026-12-24", delivery_zip: "9470" });
  assert.equal(r.complete, false, "a bad ZIP is not accepted");
  assert.ok(lastAsk().display_text.includes("Delivery ZIP code"));
  r = await turn("", { delivery_zip: "94704" });
  assert.equal(r.complete, true);
  assert.deepEqual(missingRequired(questionnaire, r.answers), []);
  assert.equal(r.answers.recipient_name, "Alex");
  const shown = db.prepare("SELECT display_text FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id").all(load().id).map(m => m.display_text);
  assert.equal(shown[0], "Partner · Alex · Christmas");
});

test("someone we have shopped for before is asked the rest in one question", () => {
  const known = { relationship: "Partner", recipient_name: "Alex", age: 22, interests: ["Gaming"], delivery_zip: "94704", gift_type: "Either" };
  const ask = nextAsk(questionnaire, known, { asked: [], returning: true }, { today });
  assert.deepEqual(ask.fields.map(f => f.id), ["occasion", "budget", "delivery_deadline"]);
  assert.ok(ask.text.includes("{name}"));
});

test("with the model: it never sees the name or ZIP, its answers are checked, and its question is shown", async () => {
  const { db, load, lastAsk } = newSession({});
  openIntake({ db, session: load(), questionnaire, userName: "Maya", today });
  const requests = [];
  const replies = [
    { answers: { relationship: "Partner", occasion: "Birthday", age: 22, interests: ["Fashion & accessories/Watches", "Not a real interest"], budget_usd: 50, gift_type: "Either" },
      reply: "A birthday gift for your partner, lovely. When do you need it, and where is it going?", ask: ["delivery_deadline", "delivery_zip"] },
    { answers: { needed_by: "2026-12-20" }, reply: "Thank you. I'm starting the search now.", ask: [] }
  ];
  const client = { messages: { create: async params => {
    requests.push(JSON.parse(JSON.stringify(params)));
    return { stop_reason: "tool_use", usage: { input_tokens: 50, output_tokens: 10 },
      content: [{ type: "tool_use", id: `call${requests.length}`, name: "intake_turn", input: replies.shift() }] };
  } } };
  const turn = (text, formAnswers) => intakeTurn({ db, session: load(), questionnaire, client, model: "claude-haiku-5-5", text, formAnswers, userName: "Maya", today, log: quiet });

  let r = await turn("It's my boyfriend Alex's birthday, his name is Alex. He's 22, likes watches, $50, either is fine. Zip is 94704.");
  const sent = JSON.stringify(requests[0].messages);
  assert.ok(!sent.includes("Alex") && !sent.includes("94704"), "the name and ZIP stay on the server");
  assert.equal(requests[0].model, "claude-haiku-5-5");
  assert.equal(requests[0].tools[0].name, "intake_turn");
  assert.equal(r.answers.recipient_name, "Alex");
  assert.equal(r.answers.delivery_zip, "94704");
  assert.deepEqual(r.answers.interests, ["Fashion & accessories/Watches"], "an interest that is not on the list is dropped");
  assert.equal(r.complete, false);
  assert.ok(lastAsk().display_text.startsWith("A birthday gift"));
  assert.deepEqual(JSON.parse(lastAsk().ui_json).fields.map(f => f.id), ["delivery_deadline"], "the ZIP was already given, so only the date is asked");

  r = await turn("by the 20th of December");
  assert.equal(r.complete, true);
  assert.equal(r.answers.delivery_deadline, "2026-12-20");
  // The second request answers the first tool call before adding the new message.
  const second = requests[1].messages.at(-1).content;
  assert.equal(second[0].type, "tool_result");
  assert.equal(second[0].tool_use_id, "call1");
  assert.ok(second[1].text.includes('"zip_given": true'));
});

test("if the model fails, the scripted question takes over", async () => {
  const { db, load, lastAsk } = newSession({});
  openIntake({ db, session: load(), questionnaire, userName: "Maya", today });
  const client = { messages: { create: async () => { throw new Error("overloaded"); } } };
  const r = await intakeTurn({ db, session: load(), questionnaire, client, model: "m", text: "for my mom, mother's day", userName: "Maya", today, log: quiet });
  assert.equal(r.answers.relationship, "Parent");
  assert.equal(r.answers.occasion, "Mother's Day");
  assert.ok(lastAsk().display_text.includes("What are they into"));
});
