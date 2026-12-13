// Step 41: the home page's first tile is a QR code of the online demo's address, and a photo can be sent while the
// questions are still being answered (kept beside the chat until the first search). Fakes only.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { createApp } from "../server/index.mjs";
import { config, loadQuestionnaire } from "../server/config.mjs";

async function serve() {
  const db = openDb(":memory:");
  const app = createApp({ db, walmart: { configured: false, callsToday: () => 0 }, client: null, momentum: {}, trendTable: [], research: { trends: [], concepts: [], stories: [], categorySignals: [] },
    questionnaire: loadQuestionnaire(), settings: { ...config, publicMode: false, accessCode: null, cookieSecret: "s" }, storyRuns: () => ({}) });
  const server = await new Promise(r => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const call = async (path, { method = "GET", body } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get("set-cookie"); if (set) cookie = set.split(";")[0];
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { db, call, close: () => server.close() };
}

test("the first home tile is the QR code of the online demo, and the picture it names is there", async () => {
  const { call, close } = await serve();
  try {
    const { body } = await call("/api/home");
    assert.equal(body.tiles.length, 4);
    const [first, second] = body.tiles;
    assert.equal(first.qr, "/assets/home/qr-demo.svg");
    assert.equal(first.url, "https://gift-concierge-81506108729.us-west1.run.app");
    assert.equal(first.cta, "gift-concierge-81506108729.us-west1.run.app");
    assert.equal(first.title, "Scan to open WalCART");
    assert.equal(second.qr, undefined, "the other tiles are as before"); assert.equal(second.promo, true);
    const svg = fs.readFileSync(new URL("../web/assets/home/qr-demo.svg", import.meta.url), "utf8");
    assert.match(svg, /^<svg [^>]*viewBox="0 0 39 39"/, "a version 4 code (33 modules) with a quiet zone of 3");
  } finally { close(); }
});

test("a photo sent by itself during the questions is kept, changes no answer, and can be taken away again", async () => {
  const { db, call, close } = await serve();
  try {
    await call("/api/login", { method: "POST", body: { identifier: "Photo Tester" } });
    const id = (await call("/api/sessions", { method: "POST", body: {} })).body.id;
    const image = { mediaType: "image/jpeg", data: Buffer.from("not really a picture").toString("base64") };
    const kept = await call(`/api/sessions/${id}/messages`, { method: "POST", body: { image } });
    assert.equal(kept.status, 200); assert.equal(kept.body.photoKept, true);
    assert.equal(kept.body.session.status, "intake"); assert.equal(kept.body.session.photoKept, true);
    assert.deepEqual(db.prepare("SELECT media_type FROM session_photos WHERE session_id = ?").all(id).map(r => r.media_type), ["image/jpeg"]);
    // A second photo replaces the first; a type that is not a picture is not kept (and alone it is an empty message).
    await call(`/api/sessions/${id}/messages`, { method: "POST", body: { image: { mediaType: "image/png", data: image.data } } });
    assert.deepEqual(db.prepare("SELECT media_type FROM session_photos WHERE session_id = ?").all(id).map(r => r.media_type), ["image/png"]);
    assert.equal((await call(`/api/sessions/${id}/messages`, { method: "POST", body: { image: { mediaType: "text/html", data: image.data } } })).status, 400);
    const gone = await call(`/api/sessions/${id}/photo`, { method: "DELETE" });
    assert.equal(gone.body.session.photoKept, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_photos").get().n, 0);
    // Deleting the chat takes its photo with it.
    await call(`/api/sessions/${id}/messages`, { method: "POST", body: { image } });
    await call(`/api/sessions/${id}`, { method: "DELETE" });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_photos").get().n, 0);
  } finally { close(); }
});
