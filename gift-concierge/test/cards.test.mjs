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

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)));

// A web folder of our own, so the tests do not depend on which artwork has arrived.
function webDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-web-"));
  fs.mkdirSync(path.join(dir, "assets", "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", "cards", "recipient-styles.json"), JSON.stringify({ styles: [
    { key: "metal", label: "Metal", group: "Classic", ink: "light" },
    { key: "cute-bear", label: "Bear", group: "Cute", ink: "dark" },
    { key: "movie-space", label: "Space adventure", group: "Movie night", ink: "light" }
  ] }));
  fs.writeFileSync(path.join(dir, "assets", "cards", "recipient-metal.jpg"), "");
  return dir;
}

/** Start the app on a free port with two signed-in shoppers, each with one recipient. */
async function start() {
  const db = openDb(":memory:");
  const walmart = { configured: false, async search() { return { products: [] }; } };
  const app = createApp({ db, walmart, client: null, momentum: {}, research, questionnaire, settings: { ...config, webDir: webDir() } });
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = async name => {
    const response = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: name }) });
    const { user } = await response.json();
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship, has_card) VALUES (?, ?, 'Friend', 1)").run(user.id, `${name}'s friend`).lastInsertRowid);
    const call = async (url, { method = "GET", body } = {}) => {
      const r = await fetch(base + url, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    return { user, recipientId, call };
  };
  return { db, base, server, a: await signIn("Avery"), b: await signIn("Blake") };
}

test("an older database gains the card_style column, and an empty style reads as metal", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gc-db-")), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE recipients (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, relationship TEXT, age INTEGER, age_recorded_on TEXT, gender TEXT, has_card INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO users (name) VALUES ('Old');
    INSERT INTO recipients (user_id, name) VALUES (1, 'Sam');`);
  old.close();
  const db = openDb(file);
  assert.ok(db.prepare("PRAGMA table_info(recipients)").all().some(c => c.name === "card_style"));
  assert.equal(db.prepare("SELECT card_style FROM recipients WHERE name = 'Sam'").get().card_style, null, "existing rows keep an empty style");
  db.close();
  assert.doesNotThrow(() => openDb(file).close(), "opening it again does not add the column twice");
});

test("card styles reach the page, and a recipient's style can be changed only to a listed one and only by its owner", async () => {
  const { db, server, a, b } = await start();
  try {
    const themes = await a.call("/api/themes");
    assert.deepEqual(themes.body.cardStyles.map(s => s.key), ["metal", "cute-bear", "movie-space"]);
    assert.deepEqual(themes.body.cardStyles.map(s => s.picture), [true, false, false], "a style whose picture has not arrived is marked");
    assert.equal(themes.body.cardStyles[1].ink, "dark");

    const before = await a.call(`/api/recipients/${a.recipientId}`);
    assert.equal(before.body.recipient.cardStyle, "metal", "no style yet means metal");

    const changed = await a.call(`/api/recipients/${a.recipientId}`, { method: "PATCH", body: { cardStyle: "cute-bear" } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.recipient.cardStyle, "cute-bear");
    assert.equal((await a.call("/api/recipients")).body.recipients.find(r => r.id === a.recipientId).cardStyle, "cute-bear", "the list carries it too");

    const unknown = await a.call(`/api/recipients/${a.recipientId}`, { method: "PATCH", body: { cardStyle: "rainbow-unicorn" } });
    assert.equal(unknown.status, 400);
    const empty = await a.call(`/api/recipients/${a.recipientId}`, { method: "PATCH", body: {} });
    assert.equal(empty.status, 400);
    assert.equal(db.prepare("SELECT card_style FROM recipients WHERE id = ?").get(a.recipientId).card_style, "cute-bear");

    const someoneElses = await a.call(`/api/recipients/${b.recipientId}`, { method: "PATCH", body: { cardStyle: "movie-space" } });
    assert.equal(someoneElses.status, 404);
    assert.equal(db.prepare("SELECT card_style FROM recipients WHERE id = ?").get(b.recipientId).card_style, null);
    assert.equal((await b.call(`/api/recipients/${b.recipientId}`)).body.recipient.cardStyle, "metal");
  } finally { server.close(); }
});

test("a demo story's chat keeps the questionnaire it acted out: each question with its controls, then the answer", async () => {
  const { server, a } = await start();
  try {
    const script = await a.call("/api/stories/maya/script");
    assert.equal(script.status, 200);
    assert.deepEqual(script.body.steps.map(st => st.step), ["who", "about", "gift", "delivery"]);
    assert.equal(script.body.prepared, false);
    const created = await a.call("/api/sessions", { method: "POST", body: { story: "maya" } });
    assert.equal(created.status, 201);
    let session;
    // Without prepared data the search starts at once; wait for the (offline) run to finish before closing.
    for (let i = 0; i < 50; i++) {
      session = (await a.call(`/api/sessions/${created.body.id}`)).body.session;
      if (!session.running) break;
      await new Promise(r => setTimeout(r, 40));
    }
    const [opening, said, about, aboutSaid] = session.thread;
    assert.equal(opening.text, "Hi Avery! I'd love to help you find a gift. Who is the gift for, and what's the occasion?");
    assert.deepEqual(opening.ui.fields.map(f => f.id), ["relationship", "occasion", "recipient_name"]);
    assert.equal(said.role, "user");
    assert.equal(said.text, "Partner · Jordan · Birthday", "the name question is acted out too (the story's demo block)");
    assert.ok(about.text.startsWith("A birthday, how wonderful!"));
    assert.ok(aboutSaid.text.startsWith("Loves gaming and streetwear."));
    assert.deepEqual(session.thread.filter(m => m.ui?.kind === "ask").map(m => m.text), script.body.steps.map(st => st.text), "the saved chat matches the script the page played");
    assert.ok(session.thread.some(m => m.text === script.body.closing));
  } finally { server.close(); }
});
