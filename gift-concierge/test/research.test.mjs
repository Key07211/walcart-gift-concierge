import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { modelBrief, validateAnswers } from "../server/brief.mjs";
import { buildFirstMessage } from "../server/agent.mjs";
import { deliveryPlan } from "../server/delivery.mjs";
import { giftGuide, loadResearch, parseCsv, trendIsCurrent } from "../server/research.mjs";
import { createRunContext, runTool } from "../server/tools.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const story = id => research.stories.find(s => s.id === id);

test("the CSV reader handles quotes, commas and line breaks inside a field", () => {
  const rows = parseCsv('﻿id,name,note\r\n1,"Mug, 12 oz","said ""hi""\nthere"\n2,Plain,\n');
  assert.deepEqual(rows, [{ id: "1", name: "Mug, 12 oz", note: 'said "hi"\nthere' }, { id: "2", name: "Plain", note: "" }]);
});

test("the team's research files load: trends with dates and sources, gift ideas with age bands, three stories", () => {
  assert.ok(research.trends.length >= 20);
  const headset = research.trends.find(t => t.topic === "gaming headset");
  assert.equal(headset.direction, "rising");
  assert.ok(headset.interests.includes("Gaming/Accessories"));
  assert.equal(headset.window_end, "2026-11-22");
  assert.ok(headset.walmart.item_ids.length > 0);
  assert.ok(!research.trends.some(t => t.topic === "personalized jewelry"), "keywords the team marked as having too little data are left out");
  assert.ok(research.concepts.length >= 100);
  assert.deepEqual(research.stories.map(s => s.id), ["maya", "michael", "david"]);
});

test("every story's answers pass the team's questionnaire on its own shopping date", () => {
  for (const s of research.stories) {
    const { errors } = validateAnswers(questionnaire, s.answers, { today: new Date(`${s.day}T12:00:00`) });
    assert.deepEqual(errors, {}, s.id);
  }
});

test("a story keeps its own shopping date, so its timing plays out as written", () => {
  const today = new Date(2027, 0, 20); // long after the stories
  const days = id => deliveryPlan({ ...story(id).answers, shopping_day: story(id).day }, today);
  assert.deepEqual([days("maya").daysLeft, days("maya").urgency], [5, "rush"]);
  assert.deepEqual([days("michael").daysLeft, days("michael").urgency], [9, "soon"]);
  assert.deepEqual([days("david").daysLeft, days("david").urgency], [6, "rush"]);
  assert.equal(modelBrief({ ...story("maya").answers, shopping_day: "2026-12-05" }, today).shopping_date, "2026-12-05");
});

test("the gift guide is matched on age and interest, and needs an age", () => {
  const forNiece = giftGuide(research, { age: 8, interests: story("michael").answers.interests });
  assert.ok(forNiece.length >= 3);
  assert.ok(forNiece.every(g => g.for_ages === "6-8"));
  assert.ok(forNiece.every(g => !/\[[A-Z]?\d+\]/.test(g.examples ?? "")), "source reference marks are removed");
  assert.deepEqual(giftGuide(research, { interests: story("david").answers.interests }), [], "no age, no guide");
});

test("the agent's first message carries the gift guide, and still no name or ZIP", () => {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const answers = { ...story("michael").answers, shopping_day: story("michael").day, recipient_name: "Lily" };
  const message = buildFirstMessage(db, { id: 1, userId, recipientId: null, answers, useCard: true, freshMode: false }, research);
  assert.ok(message.includes("<gift_guide>"));
  assert.ok(message.includes('"shopping_date": "2026-12-15"'));
  assert.ok(!message.includes("Lily") && !message.includes("94704"));
});

test("trend observations are offered for four weeks after their window, then withheld", async () => {
  assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2026-12-15"), true);
  assert.equal(trendIsCurrent({ window_end: "2026-11-22" }, "2027-05-02"), false);
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const call = async id => {
    const answers = { ...story(id).answers, shopping_day: story(id).day };
    const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json) VALUES (?, ?)").run(userId, JSON.stringify(answers)).lastInsertRowid);
    const ctx = createRunContext({ db, walmart: {}, momentum: {}, trendTable: research.trends, session: { id: sessionId, userId, recipientId: null, answers }, limits: {} });
    return JSON.parse((await runTool(ctx, "get_trending_gifts", {})).content);
  };
  const maya = await call("maya");
  assert.ok(maya.entries.some(e => e.topic.includes("gaming")));
  assert.ok(maya.entries.every(e => e.source.includes("Google Trends") && e.collected_on));
  const david = await call("david");
  assert.deepEqual(david.entries, []);
  assert.ok(david.note.includes("more than four weeks old"));
});
