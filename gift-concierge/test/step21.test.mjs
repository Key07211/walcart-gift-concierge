// Step 21 (QQ): the minor holidays. Their dates in 2026 and 2027 for every rule kind, the "minor" flag on the calendar,
// and that they change nothing else: no seasonal theme, no home reminder, no Coming up line, nothing sent to the model.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { easterDate, holidayDate, holidaysBetween, seasonalPick } from "../server/calendar.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const byName = Object.fromEntries(research.holidays.map(h => [h.name, h]));

// The spec's table: name, 2026, 2027, the occasion a new chat starts with.
const TABLE = [
  ["New Year's Day", "01-01", "01-01", null], ["Martin Luther King Jr. Day", "01-19", "01-18", null], ["Galentine's Day", "02-13", "02-13", "Just because"],
  ["Presidents' Day", "02-16", "02-15", null], ["Lunar New Year", "02-17", "02-06", null], ["International Women's Day", "03-08", "03-08", "Just because"],
  ["St. Patrick's Day", "03-17", "03-17", null], ["Eid al-Fitr (expected)", "03-20", "03-10", null], ["Easter", "04-05", "03-28", null],
  ["Siblings Day", "04-10", "04-10", "Just because"], ["National Pet Day", "04-11", "04-11", "Just because"], ["Earth Day", "04-22", "04-22", null],
  ["Teacher Appreciation Day", "05-05", "05-04", "Thank you"], ["Cinco de Mayo", "05-05", "05-05", null], ["Nurses Day", "05-06", "05-06", "Thank you"],
  ["Memorial Day", "05-25", "05-31", null], ["Best Friends Day", "06-08", "06-08", "Just because"], ["Juneteenth", "06-19", "06-19", null],
  ["Independence Day", "07-04", "07-04", null], ["Girlfriend Day", "08-01", "08-01", "Just because"], ["Friendship Day", "08-02", "08-01", "Just because"],
  ["Labor Day", "09-07", "09-06", null], ["Grandparents Day", "09-13", "09-12", "Just because"], ["Boyfriend Day", "10-03", "10-03", "Just because"],
  ["Boss's Day", "10-16", "10-16", "Thank you"], ["Sweetest Day", "10-17", "10-16", "Just because"], ["Halloween", "10-31", "10-31", null],
  ["Diwali", "11-08", "10-29", null], ["Veterans Day", "11-11", "11-11", null], ["Black Friday", "11-27", "11-26", null], ["Cyber Monday", "11-30", "11-29", null],
  ["Hanukkah begins", "12-04", "12-24", null], ["Kwanzaa begins", "12-26", "12-26", null], ["New Year's Eve", "12-31", "12-31", null]
];

const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });
function fakeClaude() {
  const requests = [];
  return { requests, messages: { create: async params => { requests.push(params); return { content: [{ type: "text", text: "Glad to help." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}
async function serve({ today = "2026-10-30", client = null } = {}) {
  const db = openDb(":memory:");
  let day = today;
  const app = createApp({ db, walmart: { configured: false }, client, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null }, today: () => day });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async (url, body, method = body ? "POST" : "GET") => {
      const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, ...(await r.json()) };
    };
  };
  return { db, server, signIn, setToday: d => { day = d; } };
}

test("every minor holiday in the table falls on its 2026 and 2027 date, with its preset occasion", () => {
  assert.equal(research.holidays.filter(h => h.minor).length, 34);
  assert.equal(research.holidays.filter(h => !h.minor).length, 5, "the five major holidays stay");
  for (const [name, d2026, d2027, occasion] of TABLE) {
    const h = byName[name];
    assert.ok(h, name);
    assert.equal(h.minor, true, name);
    assert.equal(h.theme, undefined, `${name} has no theme`);
    assert.equal(h.occasion ?? null, occasion, `${name} occasion`);
    assert.equal(holidayDate(h, 2026, research.holidays), `2026-${d2026}`, `${name} 2026`);
    assert.equal(holidayDate(h, 2027, research.holidays), `2027-${d2027}`, `${name} 2027`);
  }
});

test("each new rule kind: Easter, the last weekday, an offset, a table (and no table date in an unlisted year)", () => {
  assert.equal(byName.Easter.easter, true);
  assert.deepEqual([2024, 2025, 2026, 2027, 2028, 2038].map(easterDate), ["2024-03-31", "2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2038-04-25"]);
  assert.equal(byName["Memorial Day"].last, true);
  assert.deepEqual([2026, 2027, 2028].map(y => holidayDate(byName["Memorial Day"], y)), ["2026-05-25", "2027-05-31", "2028-05-29"]);
  assert.equal(byName["Black Friday"].offset.of, "thanksgiving");
  assert.equal(holidayDate(byName["Black Friday"], 2028, research.holidays), "2028-11-24");
  assert.equal(holidayDate(byName["Grandparents Day"], 2028, research.holidays), "2028-09-10", "Labor Day 2028 is September 4");
  assert.equal(holidayDate(byName["Black Friday"], 2026, []), null, "an offset whose base is unknown gives no date");
  const tables = ["Lunar New Year", "Eid al-Fitr (expected)", "Diwali", "Hanukkah begins"];
  assert.deepEqual(tables.map(n => holidayDate(byName[n], 2028)), ["2028-01-26", "2028-02-27", "2028-10-17", "2028-12-12"]);
  for (const n of tables) assert.equal(holidayDate(byName[n], 2029), null, `${n} 2029`);
  assert.deepEqual(holidaysBetween(research.holidays, "2029-01-01", "2029-12-31").filter(h => tables.includes(h.name)), [], "2029: the table ones are not returned");
  assert.ok(holidaysBetween(research.holidays, "2029-01-01", "2029-12-31").some(h => h.name === "Easter" && h.date === "2029-04-01"));
});

test("the calendar marks the minor holidays; Coming up, the theme and the home reminder ignore them", async () => {
  const { server, signIn, setToday } = await serve({ today: "2026-10-30" });
  try {
    const call = await signIn("Minor Holiday Watcher");
    const dec = await call("/api/calendar?from=2026-11-29&to=2027-01-09");
    assert.deepEqual(dec.holidays.map(h => [h.name, h.date, Boolean(h.minor)]), [
      ["Cyber Monday", "2026-11-30", true], ["Hanukkah begins", "2026-12-04", true], ["Christmas", "2026-12-25", false], ["Kwanzaa begins", "2026-12-26", true],
      ["New Year's Eve", "2026-12-31", true], ["New Year's Day", "2027-01-01", true]]);
    assert.ok(!("minor" in dec.holidays.find(h => h.name === "Christmas")), "the major ones are unchanged");
    const nov = await call("/api/calendar?from=2026-11-01&to=2026-11-30");
    assert.deepEqual(nov.holidays.map(h => h.name), ["Diwali", "Veterans Day", "Thanksgiving", "Black Friday", "Cyber Monday"]);
    const mar = await call("/api/calendar?from=2027-03-01&to=2027-03-31");
    assert.equal(mar.holidays.find(h => h.name === "Easter").date, "2027-03-28");
    const boss = (await call("/api/calendar?from=2026-10-01&to=2026-10-31")).holidays.find(h => h.name === "Boss's Day");
    assert.deepEqual([boss.date, boss.occasion, boss.minor], ["2026-10-16", "Thank you", true]);

    // October 30: Halloween is tomorrow, Diwali in 9 days, but no theme and no reminder; Coming up lists no minor holiday.
    const me = await call("/api/me");
    assert.equal(me.seasonal, null, "no seasonal theme (and so no banner theme and no home reminder) from a minor holiday");
    const cal = await call("/api/calendar");
    assert.equal(cal.seasonal, null);
    assert.ok(cal.comingUp.every(c => c.type !== "holiday" || ["Thanksgiving", "Christmas", "Valentine's Day", "Mother's Day", "Father's Day"].includes(c.label)), JSON.stringify(cal.comingUp));
    assert.ok(cal.comingUp.some(c => c.label === "Thanksgiving"), "the major ones still come up");
    // The pick on its own: a day before a minor holiday and nothing major near.
    assert.equal(seasonalPick({ today: "2026-07-01", holidays: research.holidays, personal: [] }), null, "Independence Day gives no theme");
    assert.equal(seasonalPick({ today: "2026-11-25", holidays: research.holidays, personal: [] }).label, "Thanksgiving", "Black Friday next door does not win");
    setToday("2026-12-02");  // Jordan's birthday (December 10) is still 8 days off
    assert.equal((await call("/api/me")).seasonal.label, "Christmas", "Hanukkah (December 4) does not take Christmas's place");
  } finally { server.close(); }
});

test("minor holidays never reach the model", async () => {
  const claude = fakeClaude();
  const { server, signIn } = await serve({ today: "2026-11-25", client: claude });
  try {
    const call = await signIn("Quiet Minor");
    await call("/api/me");
    await call("/api/calendar");
    const maya = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya");
    await call(`/api/sessions/${maya.id}/messages`, { text: "Something a little cheaper, please" });
    for (let i = 0; i < 50 && !claude.requests.length; i++) await new Promise(r => setTimeout(r, 60));
    for (let i = 0; i < 50 && (await call(`/api/sessions/${maya.id}`)).session.running; i++) await new Promise(r => setTimeout(r, 60));
    assert.ok(claude.requests.length > 0);
    const sent = JSON.stringify(claude.requests);
    for (const word of ["Black Friday", "Cyber Monday", "Hanukkah", "Kwanzaa", "Diwali", "Veterans Day", "Galentine", "minor"]) assert.ok(!sent.includes(word), word);
  } finally { server.close(); }
});
