// Step 30: the pure parts of the transitions (no browser): which transition a change of page gets, the page's block
// timing, and the memory of pictures already shown.
import assert from "node:assert/strict";
import test from "node:test";
import { pageBlockDelay, pageMode, pageOf, pictureMemory } from "../web/transitions.js";

const mode = (from, to, fromHash, toHash, extra = {}) => pageMode({ from, to, fromHash, toHash, ...extra });

test("today's cases come out as before", () => {
  assert.equal(mode("landing", "home", "#/", "#/gifts"), "short");
  assert.equal(mode("signin", "home", "#/gifts", "#/gifts"), "short", "signing in, even to the same hash");
  assert.equal(mode("home", "landing", "#/gifts", "#/"), "fade240");
  assert.equal(mode("chat", "landing", "#/s/4", "#/"), "fade240");
  assert.equal(mode("home", "chat", "#/gifts", "#/s/4"), "wash");
  assert.equal(mode("home", "card", "#/gifts", "#/r/2"), "wash");
  assert.equal(mode("card", "chat", "#/r/2", "#/new?recipient=2"), "wash");
  assert.equal(mode("chat", "chat", "#/s/4", "#/s/5"), "wash");
  assert.equal(mode("chat", "card", "#/s/4", "#/r/2"), "wash");
  assert.equal(mode("chat", "home", "#/s/4", "#/gifts"), "back");
  assert.equal(mode("card", "home", "#/r/2", "#/gifts"), "back");
  assert.equal(mode("home", "chat", "#/gifts", "#/s/4", { coverRouting: true }), "cover");
  assert.equal(mode("chat", "chat", "#/s/4", "#/s/4", { coverRouting: true }), "cover");
  assert.equal(mode(null, "home", "", "#/gifts"), "none", "the first page");
  for (const [from, to, a, b] of [["landing", "home", "#/", "#/gifts"], ["home", "landing", "#/gifts", "#/"], ["home", "chat", "#/gifts", "#/s/1"], ["chat", "home", "#/s/1", "#/gifts"]]) {
    assert.equal(mode(from, to, a, b, { reduced: true }), "fade150", `${from} -> ${to} with reduced motion`);
  }
  assert.equal(mode("home", "chat", "#/gifts", "#/s/4", { coverRouting: true, reduced: true }), "cover");
});

test("T-1: every change of page that had no transition gets the page fade", () => {
  // gift home, calendar and My data, in any direction ("calendar" is a home kind)
  assert.equal(mode("home", "home", "#/gifts", "#/calendar"), "page");
  assert.equal(mode("home", "home", "#/calendar?m=2026-12", "#/gifts"), "page");
  assert.equal(mode("home", "me", "#/gifts", "#/me"), "page");
  assert.equal(mode("me", "home", "#/me", "#/gifts"), "page");
  assert.equal(mode("home", "me", "#/calendar", "#/me"), "page");
  assert.equal(mode("me", "home", "#/me", "#/calendar"), "page");
  // My data into a chat or a preference card page; one preference card page to another
  assert.equal(mode("me", "chat", "#/me", "#/s/3"), "page");
  assert.equal(mode("me", "card", "#/me", "#/r/2"), "page");
  assert.equal(mode("card", "card", "#/r/2", "#/r/7"), "page");
  // any other change with no mode today
  assert.equal(mode("chat", "me", "#/s/3", "#/me"), "page");
  assert.equal(mode("card", "me", "#/r/2", "#/me"), "page");
  assert.equal(mode("home", "signin", "#/gifts", "#/gifts?x"), "none", "the same page");
  assert.equal(mode("home", "signin", "#/gifts", "#/me"), "page");
  // with reduced motion: the existing 150 ms fade
  assert.equal(mode("home", "me", "#/gifts", "#/me", { reduced: true }), "fade150");
});

test("T-1: no transition for the first page, the page already on screen and the calendar changing month", () => {
  assert.equal(mode(null, "me", "", "#/me"), "none");
  assert.equal(mode("home", "home", "#/gifts", "#/gifts"), "none");
  assert.equal(mode("me", "me", "#/me", "#/me"), "none");
  assert.equal(mode("card", "card", "#/r/2", "#/r/2"), "none");
  assert.equal(mode("home", "home", "#/calendar?m=2026-12", "#/calendar?m=2027-01"), "none");
  assert.equal(mode("home", "home", "#/calendar", "#/calendar?m=2027-01"), "none");
  assert.equal(mode("home", "home", "#/calendar?m=2026-12", "#/calendar?m=2027-01", { reduced: true }), "none");
  assert.equal(pageOf("#/calendar?m=2026-12"), "#/calendar");
});

test("a page's blocks: 40 ms apart, the seventh and later with the sixth, complete after 440 ms", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 12].map(pageBlockDelay), [0, 40, 80, 120, 160, 200, 200, 200]);
  assert.equal(pageBlockDelay(15) + 240, 440);
});

test("the memory of pictures already shown: once per address, never for an empty one", () => {
  const memory = pictureMemory(3);
  assert.equal(memory.first("https://i5.walmartimages.com/a.jpg"), true);
  assert.equal(memory.first("https://i5.walmartimages.com/a.jpg"), false, "a redraw does not fade it again");
  assert.equal(memory.first(""), false);
  assert.equal(memory.first(null), false);
  memory.first("b"); memory.first("c"); memory.first("d");
  assert.equal(memory.has("https://i5.walmartimages.com/a.jpg"), false, "the oldest is forgotten past the limit");
  assert.equal(memory.has("d"), true);
});
