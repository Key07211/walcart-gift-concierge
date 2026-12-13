// Step 28: an optional border on the greeting card. The border list is read from a frames.json in a temporary copy of
// the cards folder (with a generated transparent PNG for an image border), so nothing is added to web/assets/.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));
const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = () => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [11, 12, 13, 14].map(i => ({ product: product(i), detailed: true })),
  payload: { topPick: { product: product(11), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(12), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(13), product(14)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

/** A transparent RGBA PNG of the given size (all pixels clear). */
function transparentPng(width, height) {
  const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function serve() {
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-frames-"));
  const cards = path.join(webDir, "assets", "cards");
  fs.mkdirSync(cards, { recursive: true });
  fs.writeFileSync(path.join(cards, "frame-ribbon.png"), transparentPng(1080, 1440));
  fs.writeFileSync(path.join(cards, "frames.json"), JSON.stringify({ frames: [
    { key: "line", label: "Fine line", kind: "drawn", style: "line" },
    { key: "gold", label: "Gold", kind: "drawn", style: "gold" },
    { key: "Bad Key", label: "Bad", kind: "drawn", style: "line" },
    { key: "wavy", label: "Wavy", kind: "drawn", style: "wavy" },
    { key: "ribbon", label: "Ribbon", kind: "image", file: "frame-ribbon.png" },
    { key: "missing", label: "Missing", kind: "image", file: "frame-missing.png" },
    { key: "oddname", label: "Odd", kind: "image", file: "border.png" },
    { key: "nokind", label: "No kind" }
  ] }));
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: { ...config, webDir },
    storyRuns: () => ({ maya: run(), michael: run(), david: run() }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Border Tester" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const close = () => { server.close(); fs.rmSync(webDir, { recursive: true, force: true }); };
  return { db, call, close, cards };
}
const save = (call, id, frame) => call(`/api/sessions/${id}/greeting`, { text: "Happy birthday!", cardKey: "birthday-warm", from: "Love, Maya", occasion: "Birthday", style: "warm", ...(frame === undefined ? {} : { frame }) });

test("the border list keeps plain keys with a known style or an image file that is there", async () => {
  const { call, close, cards } = await serve();
  try {
    const { frames } = await call("/api/themes");
    assert.deepEqual(frames, [
      { key: "line", label: "Fine line", kind: "drawn", style: "line" },
      { key: "gold", label: "Gold", kind: "drawn", style: "gold" },
      { key: "ribbon", label: "Ribbon", kind: "image", file: "frame-ribbon.png" }
    ]);
    // Read each time: a new file shows up without a restart.
    fs.writeFileSync(path.join(cards, "frame-missing.png"), transparentPng(4, 4));
    assert.ok((await call("/api/themes")).frames.some(f => f.key === "missing"));
  } finally { close(); }
});

test("a card keeps its border; an unknown one is saved as none; every saved card carries it; older cards have none", async () => {
  const { db, call, close } = await serve();
  try {
    const { id } = await call("/api/sessions", { story: "maya" });
    await call(`/api/sessions/${id}/choose`, { itemId: "11", scripted: true });  // Maya's story chooses its top single gift
    // An older card, from before borders: none.
    const before = (await call(`/api/sessions/${id}`)).session.greeting;
    assert.equal(before.frame, null);

    let saved = (await save(call, id, "gold")).greeting;
    assert.equal(saved.frame, "gold");
    const s = (await call(`/api/sessions/${id}`)).session;
    assert.equal(s.greeting.frame, "gold");
    const recipient = (await call(`/api/recipients/${s.recipient.id}`)).recipient;
    assert.equal(recipient.cards.find(c => c.sessionId === id).frame, "gold", "the preference card's saved cards");
    const calendar = await call("/api/calendar");
    assert.equal(calendar.gifts.find(g => g.sessionId === id)?.card?.frame, "gold", "the calendar's gift marker");
    assert.equal(db.prepare("SELECT frame FROM greeting_messages WHERE session_id = ? AND saved = 1 ORDER BY id DESC LIMIT 1").get(id).frame, "gold");

    assert.equal((await save(call, id, "ribbon")).greeting.frame, "ribbon", "an image border");
    assert.equal((await save(call, id, "wavy")).greeting.frame, null, "an unknown border is saved as none");
    assert.equal((await save(call, id, "Bad Key")).greeting.frame, null);
    assert.equal((await save(call, id)).greeting.frame, null, "no border given: none");
    assert.equal((await save(call, id, "line")).greeting.frame, "line");
    // A card changed only in its border is not the card that was sent.
    db.prepare("UPDATE greeting_messages SET sent_at = datetime('now') WHERE id = (SELECT MAX(id) FROM greeting_messages WHERE session_id = ?)").run(id);
    saved = (await save(call, id, "gold")).greeting;
    assert.equal(saved.sentAt, null);
    assert.equal(saved.sentBefore, true);
  } finally { close(); }
});
