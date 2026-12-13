// Step 16: the gift calendar. Holiday dates by year, personal dates read from a card's Dates entries (and filled in for
// older rows), dates added on the calendar, the gift markers, and the seasonal theme with an injected "today".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { cardForModel } from "../server/cards.mjs";
import { holidayDate, holidaysBetween, parseDateText, seasonalPick } from "../server/calendar.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));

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

async function serve({ today = "2026-12-08", client = null } = {}) {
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

test("holiday dates are worked out for each year", () => {
  const h = Object.fromEntries(research.holidays.map(x => [x.id, x]));
  const expect = { 2026: ["2026-02-14", "2026-05-10", "2026-06-21", "2026-11-26", "2026-12-25"], 2027: ["2027-02-14", "2027-05-09", "2027-06-20", "2027-11-25", "2027-12-25"] };
  for (const [year, dates] of Object.entries(expect)) {
    assert.deepEqual(["valentines", "mothers-day", "fathers-day", "thanksgiving", "christmas"].map(id => holidayDate(h[id], Number(year))), dates, year);
  }
  assert.deepEqual(holidaysBetween(research.holidays, "2027-05-01", "2027-05-31").filter(x => !x.minor).map(x => [x.name, x.date, x.theme]), [["Mother's Day", "2027-05-09", "mothers-day"]]);
  assert.equal(h.thanksgiving.theme, "thank-you");
});

test("a Dates entry's words give its kind and day; words without a day stay off the calendar", () => {
  const cases = [["Birthday around December 10", "birthday", 12, 10], ["Birthday on December 18", "birthday", 12, 18], ["Our anniversary, March 3", "anniversary", 3, 3],
    ["Wedding 14th of June", "wedding", 6, 14], ["Graduation: 5/22", "graduation", 5, 22], ["Name day Sept 30", "other", 9, 30], ["Birthday in the spring", "birthday", null, null],
    ["Feb 30", "other", null, null], ["Feb 29 birthday", "birthday", 2, 29]];
  for (const [text, kind, month, day] of cases) assert.deepEqual(parseDateText(text), { kind, month, day }, text);
});

test("an older database gets its Dates entries read once when the columns arrive", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gc-db-")), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE card_entries (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, recipient_id INTEGER, section TEXT NOT NULL, value TEXT NOT NULL, source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', session_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO card_entries (user_id, recipient_id, section, value, source) VALUES (1, 1, 'dates', 'Birthday around December 10', 'questionnaire'), (1, 1, 'likes', 'Gaming', 'questionnaire'), (1, 1, 'dates', 'Some day', 'shopper_said');`);
  old.close();
  const db = openDb(file);
  assert.deepEqual(db.prepare("SELECT value, date_kind, date_month, date_day FROM card_entries ORDER BY id").all().map(r => [r.value, r.date_kind, r.date_month, r.date_day]),
    [["Birthday around December 10", "birthday", 12, 10], ["Gaming", null, null, null], ["Some day", "other", null, null]]);
  db.close();
});

test("the calendar gives holidays, personal dates and one gift marker per chat; a replay leaves no second marker", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Calendar Reader");
    const cal = await call("/api/calendar?from=2026-11-29&to=2027-01-09");
    assert.deepEqual(cal.holidays.filter(h => !h.minor).map(h => [h.name, h.date]), [["Christmas", "2026-12-25"]], "the major ones (step 21 adds minor ones)");
    assert.deepEqual(cal.dates.map(d => [d.label, d.date, d.kind]).sort(), [["Alex's birthday", "2026-12-18", "birthday"], ["Jordan's birthday", "2026-12-10", "birthday"]]);
    const names = cal.gifts.map(g => g.name).sort();
    assert.deepEqual(names, ["Alex", "Jordan", "Lily", "Mom"], "Alex's own gift and the three stories' gifts");
    const jordan = cal.gifts.find(g => g.name === "Jordan");
    assert.deepEqual([jordan.items.length, jordan.total, jordan.occasion, jordan.hasCard], [1, 10, "Birthday", true], "Maya's story chooses the top single gift");
    const lily = cal.gifts.find(g => g.name === "Lily");
    assert.deepEqual([lily.items.length, lily.total, lily.occasion], [2, 20, "Christmas"], "Michael's story chooses the top bundle");
    assert.equal(jordan.card.card, "birthday-warm", "the chat's saved card");
    assert.equal(cal.gifts.find(g => g.name === "Alex").chosenAt.slice(0, 10), "2026-12-06");
    assert.deepEqual(cal.comingUp.map(c => c.label), ["Jordan's birthday", "Alex's birthday", "Christmas"], "within 60 days (Valentine's Day is 68 days off)");
    assert.equal(cal.comingUp[0].days, 2);
    // Replayed twice: still one marker for Jordan.
    let current = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya").id;
    for (let i = 0; i < 2; i++) {
      const created = await call("/api/sessions", { story: "maya", replaces: current });
      await call(`/api/sessions/${created.id}/choose`, { itemId: "11", scripted: true });
      current = created.id;
    }
    const again = await call("/api/calendar?from=2026-11-29&to=2027-01-09");
    assert.equal(again.gifts.filter(g => g.name === "Jordan").length, 1);
    assert.equal(again.gifts.find(g => g.name === "Jordan").sessionId, current);
  } finally { server.close(); }
});

test("Add a date saves on the chosen card (or the shopper's own) and Remove takes it away again", async () => {
  const { db, server, signIn } = await serve();
  try {
    const call = await signIn("Date Adder");
    const lily = (await call("/api/recipients")).recipients.find(r => r.name === "Lily");
    const added = await call("/api/calendar/dates", { label: "Lily's adoption day", kind: "anniversary", month: 3, day: 3, recipientId: lily.id });
    assert.equal(added.status, 201);
    assert.ok((await call(`/api/recipients/${lily.id}`)).recipient.entries.some(e => e.section === "dates" && e.value === "Lily's adoption day, March 3"));
    let cal = await call("/api/calendar?from=2027-02-28&to=2027-04-10");
    assert.deepEqual(cal.dates.map(d => [d.label, d.date]), [["Lily's anniversary", "2027-03-03"]]);
    const own = await call("/api/calendar/dates", { label: "Our anniversary", kind: "anniversary", month: 4, day: 1 });
    assert.ok((await call("/api/me/card")).entries.some(e => e.id === own.entry.id), "the shopper's own date shows in My data");
    assert.ok(!JSON.stringify(cardForModel(db, db.prepare("SELECT id FROM users WHERE name = 'Date Adder'").get().id, null)).includes("anniversary"), "and stays off the model's card");
    cal = await call("/api/calendar?from=2027-02-28&to=2027-04-10");
    assert.deepEqual(cal.dates.map(d => d.label).sort(), ["Lily's anniversary", "Our anniversary"]);
    for (const id of [added.entry.id, own.entry.id]) await call(`/api/entries/${id}`, { status: "removed" }, "PATCH");
    cal = await call("/api/calendar?from=2027-02-28&to=2027-04-10");
    assert.deepEqual(cal.dates, []);
    assert.ok(!(await call(`/api/recipients/${lily.id}`)).recipient.entries.some(e => e.value.startsWith("Lily's adoption day")));
    assert.equal((await call("/api/calendar/dates", { label: "x", kind: "birthday", month: 2, day: 30 })).status, 400);
    assert.equal((await call("/api/calendar/dates", { label: "x", kind: "party", month: 2, day: 3 })).status, 400);
    // An entry typed on the card is read the same way.
    await call(`/api/recipients/${lily.id}/entries`, { section: "dates", value: "Graduation June 12" });
    cal = await call("/api/calendar?from=2027-05-30&to=2027-07-10");
    assert.deepEqual(cal.dates.map(d => [d.label, d.date]), [["Lily's graduation", "2027-06-12"]]);
  } finally { server.close(); }
});

test("the seasonal theme: the window, the nearest date, a personal date first on a tie, and the switch", async () => {
  const { db, server, signIn, setToday } = await serve({ today: "2026-12-08" });
  try {
    const call = await signIn("Season Watcher");
    // Jordan's card only, as in the spec's example.
    const alex = (await call("/api/recipients")).recipients.find(r => r.name === "Alex");
    await call(`/api/recipients/${alex.id}`, undefined, "DELETE");
    let me = await call("/api/me");
    assert.deepEqual([me.seasonal.theme, me.seasonal.label, me.seasonal.days, me.seasonal.kind, me.seasonal.occasion], ["birthday", "Jordan's birthday", 2, "personal", "Birthday"]);
    assert.ok(me.seasonal.giftChosenAt, "Maya's story chose a birthday gift for Jordan, so the reminder says so");
    setToday("2026-12-12");
    me = await call("/api/me");
    assert.deepEqual([me.seasonal.theme, me.seasonal.label, me.seasonal.days], ["christmas", "Christmas", 13]);
    setToday("2026-11-20");
    assert.deepEqual([(await call("/api/me")).seasonal.theme, (await call("/api/me")).seasonal.days], ["thank-you", 6], "Thanksgiving, November 26");
    setToday("2026-11-30");
    assert.equal((await call("/api/me")).seasonal, null, "after Thanksgiving, and Christmas starts on 1 December");
    setToday("2026-12-01");
    assert.equal((await call("/api/me")).seasonal.theme, "christmas");
    setToday("2027-03-01");
    assert.equal((await call("/api/me")).seasonal, null);
    setToday("2027-02-01");
    assert.equal((await call("/api/me")).seasonal.theme, "valentines");
    setToday("2027-05-02");
    assert.equal((await call("/api/me")).seasonal.label, "Mother's Day");
    // A personal date on a holiday wins.
    const jordan = (await call("/api/recipients")).recipients.find(r => r.name === "Jordan");
    await call("/api/calendar/dates", { label: "Wedding", kind: "wedding", month: 12, day: 25, recipientId: jordan.id });
    setToday("2026-12-20");
    me = await call("/api/me");
    assert.deepEqual([me.seasonal.theme, me.seasonal.label], ["wedding", "Jordan's wedding"]);
    // With Alex's card (birthday December 18), December 12 is Alex's week: the nearest date wins.
    const other = await signIn("Season Watcher Two");
    setToday("2026-12-12");
    assert.deepEqual([(await other("/api/me")).seasonal.label, (await other("/api/me")).seasonal.days], ["Alex's birthday", 6]);
    // The switch, saved per account.
    assert.equal((await call("/api/me", { seasonalTheme: false }, "PATCH")).seasonal, null);
    assert.equal((await call("/api/me")).seasonalOn, false);
    assert.equal(db.prepare("SELECT seasonal_theme FROM users WHERE name = 'Season Watcher'").get().seasonal_theme, 0);
    assert.equal((await other("/api/me")).seasonalOn, true, "the other account is unchanged");
    await call("/api/me", { seasonalTheme: true }, "PATCH");
    assert.ok((await call("/api/me")).seasonal);
  } finally { server.close(); }
});

test("a holiday tie goes to the personal date; the pick itself is plain data", () => {
  const pick = seasonalPick({ today: "2026-12-20", holidays: research.holidays, personal: [{ label: "Sam's birthday", kind: "birthday", month: 12, day: 25 }] });
  assert.deepEqual([pick.label, pick.kind, pick.days], ["Sam's birthday", "personal", 5]);
  assert.equal(seasonalPick({ today: "2026-12-20", holidays: research.holidays, personal: [{ label: "Name day", kind: "other", month: 12, day: 21 }] }).label, "Christmas", "an Other date has no theme");
});

test("holidays, reminders and dates added on the calendar never reach the model", async () => {
  const claude = fakeClaude();
  const { server, signIn } = await serve({ client: claude });
  try {
    const call = await signIn("Quiet Calendar");
    await call("/api/calendar/dates", { label: "Our secret anniversary", kind: "anniversary", month: 12, day: 9 });
    await call("/api/me");
    await call("/api/calendar");
    const maya = (await call("/api/sessions")).sessions.find(s => s.story.id === "maya");
    await call(`/api/sessions/${maya.id}/messages`, { text: "Something a little cheaper, please" });
    for (let i = 0; i < 50 && !claude.requests.length; i++) await new Promise(r => setTimeout(r, 60));
    for (let i = 0; i < 50 && (await call(`/api/sessions/${maya.id}`)).session.running; i++) await new Promise(r => setTimeout(r, 60));
    assert.ok(claude.requests.length > 0);
    const sent = JSON.stringify(claude.requests);
    for (const word of ["Christmas is", "Thanksgiving", "secret anniversary", "Jordan", "example.com", "seasonal"]) assert.ok(!sent.includes(word), word);
  } finally { server.close(); }
});
