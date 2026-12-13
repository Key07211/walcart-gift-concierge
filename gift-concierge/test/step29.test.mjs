// Step 29: picture-frame borders and sticker sets on the greeting card. The lists are read from a temporary copy of the
// cards folder with generated files, so nothing is added to web/assets/. The geometry and layout rules are tested on
// the real openings and with a stand-in measure.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";
import { CARD, cardTextLayout, frameFace, fromLineLayout } from "../web/card-layout.js";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = () => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [11, 12, 13, 14].map(i => ({ product: product(i), detailed: true })),
  payload: { topPick: { product: product(11), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(12), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(13), product(14)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

async function serve() {
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-stickers-"));
  const cards = path.join(webDir, "assets", "cards");
  fs.mkdirSync(cards, { recursive: true });
  for (const name of ["frame-thin.png", "frame-wide.webp", "frame-wide-thumb.webp", "frame-nothumb.webp", "frame-bad.webp", "frame-narrow.webp",
    "sticker-hearts.webp", "sticker-hearts-thumb.webp", "sticker-party.png", "sticker-odd.webp", "sticker-sky.webp", "oddsticker.webp"]) fs.writeFileSync(path.join(cards, name), "x");
  fs.writeFileSync(path.join(cards, "frames.json"), JSON.stringify({ frames: [
    { key: "line", label: "Fine line", kind: "drawn", style: "line" },
    { key: "thin", label: "Thin picture", kind: "image", file: "frame-thin.png" },
    { key: "wide", label: "Wide", kind: "image", file: "frame-wide.webp", thumb: "frame-wide-thumb.webp", opening: [0.1, 0.08, 0.9, 0.92] },
    { key: "nothumb", label: "No thumb", kind: "image", file: "frame-nothumb.webp", thumb: "frame-nothumb-thumb.webp", opening: [0.06, 0.05, 0.94, 0.95] },
    { key: "bad", label: "Bad opening", kind: "image", file: "frame-bad.webp", opening: [0.9, 0.1, 0.1, 0.9] },
    { key: "narrow", label: "Narrow opening", kind: "image", file: "frame-narrow.webp", opening: [0.3, 0.1, 0.7, 0.9] },
    { key: "three", label: "Three numbers", kind: "image", file: "frame-wide.webp", opening: [0.1, 0.1, 0.9] },
    { key: "gif", label: "Gif", kind: "image", file: "frame-x.gif" }
  ] }));
  fs.writeFileSync(path.join(cards, "stickers.json"), JSON.stringify({ stickers: [
    { key: "hearts", label: "Hearts", file: "sticker-hearts.webp", thumb: "sticker-hearts-thumb.webp", fromWidth: 0.62 },
    { key: "party", label: "Party", file: "sticker-party.png", thumb: "sticker-party-thumb.png", fromWidth: 0.95 },
    { key: "sky", label: "Sky", file: "sticker-sky.webp", fromWidth: "wide" },
    { key: "Bad Key", label: "Bad", file: "sticker-odd.webp" },
    { key: "odd", label: "Odd name", file: "oddsticker.webp" },
    { key: "gone", label: "Missing", file: "sticker-gone.webp" }
  ] }));
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: { ...config, webDir },
    storyRuns: () => ({ maya: run(), michael: run(), david: run() }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Sticker Tester" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const close = () => { server.close(); fs.rmSync(webDir, { recursive: true, force: true }); };
  return { db, call, close };
}

test("border list: .png and .webp pass, a wrong opening drops the entry, a missing thumb keeps it without one", async () => {
  const { call, close } = await serve();
  try {
    const { frames } = await call("/api/themes");
    assert.deepEqual(frames, [
      { key: "line", label: "Fine line", kind: "drawn", style: "line" },
      { key: "thin", label: "Thin picture", kind: "image", file: "frame-thin.png" },
      { key: "wide", label: "Wide", kind: "image", file: "frame-wide.webp", thumb: "frame-wide-thumb.webp", opening: [0.1, 0.08, 0.9, 0.92] },
      { key: "nothumb", label: "No thumb", kind: "image", file: "frame-nothumb.webp", opening: [0.06, 0.05, 0.94, 0.95] }
    ]);
  } finally { close(); }
});

test("sticker list: bad key, wrong file name and missing file are dropped; fromWidth out of range becomes 0.5", async () => {
  const { call, close } = await serve();
  try {
    const { stickers } = await call("/api/themes");
    assert.deepEqual(stickers, [
      { key: "hearts", label: "Hearts", file: "sticker-hearts.webp", thumb: "sticker-hearts-thumb.webp", fromWidth: 0.62 },
      { key: "party", label: "Party", file: "sticker-party.png", fromWidth: 0.5 },
      { key: "sky", label: "Sky", file: "sticker-sky.webp", fromWidth: 0.5 }
    ]);
  } finally { close(); }
});

test("a card keeps its sticker set next to its border; unknown is none; every saved card carries it; a new set after sending is a change", async () => {
  const { db, call, close } = await serve();
  try {
    const { id } = await call("/api/sessions", { story: "maya" });
    await call(`/api/sessions/${id}/choose`, { itemId: "11", scripted: true });  // Maya's story chooses its top single gift
    assert.equal((await call(`/api/sessions/${id}`)).session.greeting.sticker, null, "an older card has none");
    const save = (sticker, frame) => call(`/api/sessions/${id}/greeting`, { text: "Happy birthday!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm", frame, sticker });
    const saved = (await save("hearts", "wide")).greeting;
    assert.deepEqual([saved.sticker, saved.frame], ["hearts", "wide"], "a border and a set together");
    const s = (await call(`/api/sessions/${id}`)).session;
    assert.equal(s.greeting.sticker, "hearts");
    const recipient = (await call(`/api/recipients/${s.recipient.id}`)).recipient;
    assert.equal(recipient.cards.find(c => c.sessionId === id).sticker, "hearts");
    assert.equal((await call("/api/calendar")).gifts.find(g => g.sessionId === id)?.card?.sticker, "hearts");
    assert.equal((await save("Bad Key")).greeting.sticker, null);
    assert.equal((await save("confetti")).greeting.sticker, null, "an unknown set is saved as none");
    assert.equal((await save()).greeting.sticker, null);
    // Sent, then given another set: changed.
    await save("hearts", "wide");
    db.prepare("UPDATE greeting_messages SET sent_at = datetime('now') WHERE id = (SELECT MAX(id) FROM greeting_messages WHERE session_id = ?)").run(id);
    assert.ok((await save("hearts", "wide")).greeting.sentAt, "the same card is still the one sent");
    const changed = (await save("party", "wide")).greeting;
    assert.equal(changed.sentAt, null);
    assert.equal(changed.sentBefore, true);
  } finally { close(); }
});

test("a card inside each of the five frames keeps 3:4, covers the whole opening and hides at most 5% of its width per side", () => {
  const frames = JSON.parse(fs.readFileSync(new URL("../web/assets/cards/frames.json", import.meta.url), "utf8")).frames.filter(f => f.opening);
  assert.equal(frames.length, 5);
  for (const { key, opening: [l, t, r, b] } of frames) {
    const f = frameFace([l, t, r, b]);
    assert.ok(Math.abs((f.w * CARD.width) / (f.h * CARD.height) - 3 / 4) < 1e-9, `${key}: 3:4`);
    assert.ok(f.x <= l + 1e-9 && f.x + f.w >= r - 1e-9 && f.y <= t + 1e-9 && f.y + f.h >= b - 1e-9, `${key}: covers the opening`);
    assert.ok((l - f.x) / f.w <= 0.05 && (f.x + f.w - r) / f.w <= 0.05, `${key}: at most 5% hidden at the sides`);
    assert.ok((t - f.y) / f.h <= 0.05 && (f.y + f.h - b) / f.h <= 0.05, `${key}: at most 5% hidden at top and bottom`);
    assert.deepEqual(f.clip, { x: l, y: t, w: r - l, h: b - t });
  }
});

test("layout: with stickers and no From line the words end at 0.85; the From line's size rule", () => {
  // A stand-in measure: each character is 0.5 of the font size wide.
  const measure = (text, size) => String(text).length * size * 0.5;
  const text = "word ".repeat(60).trim();
  assert.equal(cardTextLayout({ text, hasFrom: false, measure, stickers: true }).zoneBottom, CARD.height * 0.85);
  assert.equal(cardTextLayout({ text, hasFrom: false, measure }).zoneBottom, CARD.height * 0.875, "without stickers, as before");
  assert.equal(cardTextLayout({ text, hasFrom: true, measure, stickers: true }).zoneBottom, CARD.height * 0.85);
  // A short line: the smaller of 40 and the words' size.
  assert.deepEqual(fromLineLayout({ from: "Love, Maya", wordsSize: 46, measure }), { size: 40, maxWidth: 1080 * 0.84, width: 200, squeeze: 1 });
  assert.equal(fromLineLayout({ from: "Love, Maya", wordsSize: 34, measure }).size, 34);
  // A line that needs a smaller size beside stickers: 34 characters in 0.4 of the card (432 px) -> 24 is 408 px.
  const grandma = "With love from Grandma and Grandpa";
  assert.equal(fromLineLayout({ from: grandma, wordsSize: 40, maxFraction: 0.4, measure }).size, 24);
  assert.equal(fromLineLayout({ from: grandma, wordsSize: 40, maxFraction: 0.84, measure }).size, 40, "fits at 40 in the full width");
  assert.equal(fromLineLayout({ from: grandma, wordsSize: 40, maxFraction: 0.5, measure }).size, 30);
  // Too long even at 24: stays at 24 and is squeezed into the width.
  const long = "x".repeat(60);
  const squeezed = fromLineLayout({ from: long, wordsSize: 40, maxFraction: 0.4, measure });
  assert.equal(squeezed.size, 24);
  assert.ok(squeezed.squeeze < 1 && Math.abs(squeezed.width - 432) < 1e-9);
});
