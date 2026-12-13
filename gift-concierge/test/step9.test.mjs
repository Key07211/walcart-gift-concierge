import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config } from "../server/config.mjs";
import { loadResearch } from "../server/research.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));

const product = id => ({ id: String(id), name: `Item ${id}`, price: 10, rating: 4.5, reviews: 5, image: "https://i5.walmartimages.com/x.jpg", thumbnail: "https://i5.walmartimages.com/x.jpg",
  url: `https://www.walmart.com/ip/${id}`, soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] });
const run = n => ({ recordedAt: "2026-12-06T10:00:00.000Z", greeting: "Happy day, {name}!", progress: [],
  products: [1, 2, 3, 4].map(i => ({ product: product(n * 10 + i), detailed: true })),
  payload: { topPick: { product: product(n * 10 + 1), headline: "Top", reason: "A long enough reason for this pick." }, alternatives: [{ product: product(n * 10 + 2), reason: "Good." }],
    bundles: [{ title: "Set", reason: "Fine.", items: [product(n * 10 + 3), product(n * 10 + 4)], total: 20 }], reserve: { singles: [], bundles: [] }, shown: [], source: "agent" } });

async function serve() {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false }, client: null, momentum: {}, research, questionnaire, settings: config,
    storyRuns: () => ({ maya: run(1), michael: run(2), david: run(3) }), snapshot: { product: () => null } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return async (url, body) => (await fetch(base + url, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  };
  return { db, server, signIn };
}

test("replaying a story from its own chat replaces that chat and keeps its Demo mark", async () => {
  const { server, signIn } = await serve();
  try {
    const call = await signIn("Replay Tester");
    const before = (await call("/api/sessions")).sessions;
    assert.equal(before.length, 3, "the three demo chats");
    const maya = before.find(s => s.story.id === "maya");
    assert.equal(maya.ownContent, false, "nothing of the shopper's own yet");
    const created = await call("/api/sessions", { story: "maya", replaces: maya.id });
    assert.equal(created.replaced, maya.id);
    const after = (await call("/api/sessions")).sessions;
    assert.equal(after.length, 3, "no pile-up");
    assert.ok(!after.some(s => s.id === maya.id), "the old chat is gone");
    const fresh = after.find(s => s.id === created.id);
    assert.equal(fresh.demo, true, "the new chat keeps the Demo mark");
    assert.equal(fresh.story.id, "maya");

    // Choosing a gift other than the story's own (Maya's story chooses the top single gift, 11) is the shopper's own
    // content: the page asks before replacing such a chat.
    await call(`/api/sessions/${created.id}/choose`, { itemId: "12" });
    assert.equal((await call("/api/sessions")).sessions.find(s => s.id === created.id).ownContent, true);
    assert.equal((await call(`/api/sessions/${created.id}`)).session.ownContent, true);
  } finally { server.close(); }
});

test("replaces is ignored for someone else's chat, another story's chat, or an ordinary chat", async () => {
  const { db, server, signIn } = await serve();
  try {
    const a = await signIn("Avery Replay"), b = await signIn("Blake Replay");
    const count = () => db.prepare("SELECT COUNT(*) AS n FROM gift_sessions").get().n;
    const blakesMaya = (await b("/api/sessions")).sessions.find(s => s.story.id === "maya");
    const averysMichael = (await a("/api/sessions")).sessions.find(s => s.story.id === "michael");
    const ordinary = (await a("/api/sessions", {})).id;
    for (const replaces of [blakesMaya.id, averysMichael.id, ordinary]) {
      const n = count();
      const created = await a("/api/sessions", { story: "maya", replaces });
      assert.equal(created.replaced, null);
      assert.equal(count(), n + 1, "a new chat, and nothing deleted");
      assert.equal(db.prepare("SELECT demo FROM gift_sessions WHERE id = ?").get(created.id).demo, null, "no Demo mark to inherit");
    }
    assert.ok(db.prepare("SELECT 1 FROM gift_sessions WHERE id = ?").get(blakesMaya.id));
    assert.ok(db.prepare("SELECT 1 FROM gift_sessions WHERE id = ?").get(averysMichael.id));
    assert.ok(db.prepare("SELECT 1 FROM gift_sessions WHERE id = ?").get(ordinary));
  } finally { server.close(); }
});
