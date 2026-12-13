// Step 24: the words on a greeting card start below each picture. textTop for every card, the card list passing it on,
// the shared layout (never above textTop, never past the zone's bottom), and the 240-character limit on the agent's message.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { CARD_MESSAGE_MAX, createRunContext, runTool, shortenMessage } from "../server/tools.mjs";
import { CARD, cardTextLayout, wrapWords } from "../web/card-layout.js";

const cards = JSON.parse(fs.readFileSync(new URL("../web/assets/cards/greeting-cards.json", import.meta.url), "utf8")).cards;
const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
// A stand-in for the canvas: Georgia averages about half an em per character.
const measure = (text, size) => text.length * size * 0.52;
const words = n => "Happy birthday to someone who makes every ordinary day feel like a small celebration and always ".repeat(4).slice(0, n).trim();

test("every card has a textTop between 0.6 and 0.72", () => {
  assert.ok(cards.length >= 30);  // more are added with scripts/add_art.py
  for (const c of cards) assert.ok(c.textTop >= 0.6 && c.textTop <= 0.72, `${c.key}: ${c.textTop}`);
});

test("the card list the page receives carries each card's textTop", async () => {
  const app = createApp({ db: openDb(":memory:"), walmart: { configured: false }, momentum: {}, research, questionnaire, settings: config, snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const themes = await (await fetch(`http://127.0.0.1:${server.address().port}/api/themes`)).json();
    assert.equal(themes.greetingCards.length, cards.length);
    for (const c of themes.greetingCards) assert.equal(c.textTop, cards.find(x => x.key === c.key).textTop, c.key);
  } finally { server.close(); }
});

test("the layout: the block is never above textTop and never past the zone's bottom; it shrinks to fit, not below 20", () => {
  for (const textTop of [0.62, 0.703]) {
    for (const hasFrom of [true, false]) {
      for (const n of [60, 150, 240, 280]) {
        const text = words(n);
        const l = cardTextLayout({ text, hasFrom, textTop, measure });
        const bottom = CARD.height * (hasFrom ? 0.85 : 0.875);
        assert.ok(l.top >= CARD.height * textTop - 1e-9, `top ${textTop} ${hasFrom} ${n}`);
        assert.ok(l.top + l.lines.length * l.lineHeight <= bottom + 1e-9, `bottom ${textTop} ${hasFrom} ${n}`);
        assert.ok(l.size <= 46 && l.size >= 20 && l.size % 2 === 0);
        assert.ok(l.lines.every(line => measure(line, l.size) <= CARD.width * 0.84 || !line.includes(" ")), "84% wide");
        assert.equal(l.lines.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "), "nothing dropped when it fits");
        // Centred in the zone.
        assert.ok(Math.abs((l.top - l.zoneTop) - (l.zoneBottom - (l.top + l.lines.length * l.lineHeight))) < 1e-6);
      }
    }
  }
  // Short words keep the full size; longer ones get smaller.
  assert.equal(cardTextLayout({ text: words(60), textTop: 0.62, measure }).size, 46);
  assert.ok(cardTextLayout({ text: words(280), hasFrom: true, textTop: 0.703, measure }).size < 46);
  // A card with no textTop uses 0.64.
  assert.equal(cardTextLayout({ text: "Hi", measure }).zoneTop, CARD.height * 0.64);
  // Far too much (many short lines) at the floor: kept inside the zone, with "…" where it stops.
  const flood = cardTextLayout({ text: Array.from({ length: 30 }, (_, i) => `Line ${i}`).join("\n"), hasFrom: true, textTop: 0.703, measure });
  assert.equal(flood.size, 20);
  assert.ok(flood.top >= CARD.height * 0.703 && flood.top + flood.lines.length * flood.lineHeight <= CARD.height * 0.85 + 1e-9);
  assert.match(flood.lines.at(-1), /…$/);
  assert.deepEqual(wrapWords("one\n\ntwo", 46, measure), ["one", "", "two"], "the shopper's own line breaks stay");
});

test("the ready-made wordings are 240 characters or fewer", () => {
  const source = fs.readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  const block = source.match(/const CARD_WORDING = (\{[\s\S]*?\n\});/)[1];
  const wording = Function(`return (${block})`)();
  const all = Object.values(wording).flat();
  assert.ok(all.length >= 30);
  for (const text of all) assert.ok(text.length <= 240, text);
  assert.match(source, /id="greeting-input" rows="5" maxlength="280"/);
});

test("the agent's card message: 240 characters at most, sent back once, then cut at a sentence", async () => {
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('Writer')").run().lastInsertRowid);
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json) VALUES (?, ?)").run(userId, JSON.stringify({ occasion: "Birthday", budget: 50 })).lastInsertRowid);
  const ctx = createRunContext({ db, walmart: {}, momentum: {}, trendTable: [], session: { id: sessionId, userId, answers: { occasion: "Birthday", budget: 50 } }, limits: config.limits });
  assert.equal(CARD_MESSAGE_MAX, 240);
  const exact = "A".repeat(239) + ".";
  assert.equal(JSON.parse((await runTool(ctx, "present_message", { text: exact })).content).shown, true, "240 is fine");
  const long = "Happy birthday, {name}! I hope this year brings you every good thing. ".repeat(5).trim();
  assert.ok(long.length > 240);
  const first = JSON.parse((await runTool(ctx, "present_message", { text: long })).content);
  assert.match(first.error, /Keep it to 240 characters or fewer/);
  const second = JSON.parse((await runTool(ctx, "present_message", { text: long })).content);
  assert.equal(second.shown, true);
  const saved = db.prepare("SELECT body FROM greeting_messages ORDER BY id DESC LIMIT 1").get().body;
  assert.ok(saved.length <= 240 && /[.!?]$/.test(saved), saved);
  assert.ok(shortenMessage("word ".repeat(80)).length <= 240);
  const tool = (await import("../server/tools.mjs")).toolDefinitions.find(t => t.name === "present_message");
  assert.match(tool.description, /240 characters at most/);
});
