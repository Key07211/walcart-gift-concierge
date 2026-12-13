// Step 40: the database kept outside the running server (server/backup.mjs). A fake bucket only: no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { createBackup, metadataToken } from "../server/backup.mjs";
import { createApp } from "../server/index.mjs";
import { config, loadQuestionnaire } from "../server/config.mjs";

const quiet = { warn() {}, log() {} };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-step40-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A bucket in memory that answers like Cloud Storage's JSON API. `fail` makes the next n downloads answer 503. */
function fakeBucket() {
  const objects = new Map(), calls = [];
  const bucket = { objects, calls, failDownloads: 0, failUploads: 0 };
  bucket.fetch = async (url, options = {}) => {
    const u = new URL(url); calls.push({ method: options.method ?? "GET", path: u.pathname, auth: options.headers?.authorization });
    if (u.pathname.startsWith("/upload/")) {
      if (bucket.failUploads > 0) { bucket.failUploads--; return new Response("no", { status: 503 }); }
      objects.set(u.searchParams.get("name"), Buffer.from(options.body)); return Response.json({ ok: true });
    }
    if (bucket.failDownloads > 0) { bucket.failDownloads--; return new Response("no", { status: 503 }); }
    const name = decodeURIComponent(u.pathname.split("/o/")[1]);
    return objects.has(name) ? new Response(objects.get(name)) : new Response("none", { status: 404 });
  };
  return bucket;
}
const backupFor = (bucket, file) => createBackup({ bucket: "b", object: "data.sqlite", file, token: async () => "T", fetchFn: bucket.fetch, log: quiet, retryMs: 1 });
const names = db => db.prepare("SELECT name FROM users ORDER BY id").all().map(r => r.name);

test("no copy yet: the server starts empty and may save; what it saves, the next server gets back", async () => {
  const bucket = fakeBucket(), fileA = path.join(dir, "a.sqlite"), fileB = path.join(dir, "b.sqlite");
  const a = backupFor(bucket, fileA);
  assert.equal(await a.restore(), "empty");
  const dbA = openDb(fileA);
  dbA.prepare("INSERT INTO users (name) VALUES ('Sparky')").run();
  assert.equal(await a.save(dbA), "saved");
  assert.equal(await a.save(dbA), "unchanged", "nothing written since: no upload");
  dbA.prepare("INSERT INTO users (name) VALUES ('Second')").run();
  assert.equal(await a.finish(dbA), "saved", "the last copy at the stop signal");
  assert.equal(bucket.calls.filter(c => c.method === "POST").length, 2);
  assert.ok(bucket.calls.every(c => c.auth === "Bearer T"));
  assert.equal(fs.readdirSync(dir).filter(f => f.includes(".copy-")).length, 0, "the working copy is removed");
  dbA.close();
  // A new server: the saved copy comes first, and the accounts keep their ids.
  const b = backupFor(bucket, fileB);
  assert.equal(await b.restore(), "restored");
  const dbB = openDb(fileB);
  assert.deepEqual(names(dbB), ["Sparky", "Second"]);
  assert.equal(dbB.prepare("INSERT INTO users (name) VALUES ('Third')").run().lastInsertRowid, 3, "ids go on; none is given twice");
  dbB.close();
});

test("a copy that cannot be fetched is never replaced by an empty database", async () => {
  const bucket = fakeBucket(), file = path.join(dir, "c.sqlite");
  const first = backupFor(bucket, path.join(dir, "c0.sqlite"));
  await first.restore(); const db0 = openDb(path.join(dir, "c0.sqlite")); db0.prepare("INSERT INTO users (name) VALUES ('Kept')").run(); await first.save(db0); db0.close();
  const saved = Buffer.from(bucket.objects.get("data.sqlite"));
  bucket.failDownloads = 3;
  const broken = backupFor(bucket, file);
  assert.equal(await broken.restore(), "failed");
  assert.equal(broken.canSave, false);
  const db = openDb(file);
  db.prepare("INSERT INTO users (name) VALUES ('Lost')").run();
  assert.equal(await broken.save(db, { force: true }), "off");
  assert.equal(await broken.finish(db), "off");
  db.close();
  assert.ok(saved.equals(bucket.objects.get("data.sqlite")), "the saved copy is untouched");
  // Two failures and then an answer: the third attempt restores.
  bucket.failDownloads = 2;
  const patient = backupFor(bucket, path.join(dir, "c2.sqlite"));
  assert.equal(await patient.restore(), "restored");
  // Something that is not a database is refused too.
  bucket.objects.set("data.sqlite", Buffer.from("<html>error page</html>".repeat(10)));
  assert.equal(await backupFor(bucket, path.join(dir, "c3.sqlite")).restore(), "failed");
});

test("a failed upload is tried again at the next save; several quick requests make one copy", async () => {
  const bucket = fakeBucket(), file = path.join(dir, "d.sqlite");
  const b = backupFor(bucket, file);
  await b.restore();
  const db = openDb(file);
  db.prepare("INSERT INTO users (name) VALUES ('A')").run();
  bucket.failUploads = 1;
  assert.equal(await b.save(db), "failed");
  assert.equal(await b.save(db), "saved", "still counted as changed");
  const before = bucket.calls.filter(c => c.method === "POST").length;
  db.prepare("INSERT INTO users (name) VALUES ('B')").run();
  b.soon(db, 20); b.soon(db, 20); b.soon(db, 20);
  await new Promise(r => setTimeout(r, 120));
  assert.equal(bucket.calls.filter(c => c.method === "POST").length, before + 1);
  db.close();
});

test("the server's own token is asked for once and kept", async () => {
  let asked = 0;
  const token = metadataToken(async (url, options) => { asked++; assert.match(url, /metadata\.google\.internal/); assert.equal(options.headers["Metadata-Flavor"], "Google"); return Response.json({ access_token: "abc", expires_in: 3600 }); });
  assert.equal(await token(), "abc"); assert.equal(await token(), "abc");
  assert.equal(asked, 1);
  await assert.rejects(metadataToken(async () => new Response("no", { status: 500 }))(), /no access token/);
});

test("the page is told when the data outlives a restart, in the public demo only", async () => {
  const serve = async settings => {
    const db = openDb(":memory:");
    const app = createApp({ db, walmart: { configured: false, callsToday: () => 0 }, client: null, momentum: {}, trendTable: [], research: { trends: [], concepts: [], stories: [], categorySignals: [] },
      questionnaire: loadQuestionnaire(), settings: { ...config, accessCode: null, cookieSecret: "s", ...settings }, storyRuns: () => ({}) });
    const server = await new Promise(r => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    try { return await (await fetch(`http://127.0.0.1:${server.address().port}/api/me`)).json(); } finally { server.close(); }
  };
  assert.equal((await serve({ publicMode: true, backup: { bucket: "b" } })).dataKept, true);
  assert.equal((await serve({ publicMode: true, backup: { bucket: null } })).dataKept, false);
  assert.equal((await serve({ publicMode: false, backup: { bucket: "b" } })).dataKept, false);
  assert.equal(config.backup.object, "gift-concierge.sqlite"); assert.equal(config.backup.seconds, 10);
});
