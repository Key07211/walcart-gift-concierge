// Step 40: the public demo's database kept outside the running server. The host (Cloud Run) replaces the server now and
// then, and every deploy starts a new one; the database is a file inside it, so each time all accounts and chats were
// lost. With DB_BACKUP_BUCKET set, a new server first fetches the latest copy from a private Cloud Storage bucket, and
// the running one sends a full copy back whenever something changed: a moment after each request that writes, every few
// seconds while there is activity, and once more when the host tells it to stop. No library: Cloud Storage's JSON API
// with the server's own identity (the metadata server's token). Without the setting nothing here runs.
//
// One writer is assumed (the service runs a single instance). A server that could not fetch the copy for any reason other
// than "there is none yet" never uploads, so a passing failure cannot replace a good copy with an empty database.
import fs from "node:fs";
import path from "node:path";

const TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const enc = encodeURIComponent;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The server's own access token on Cloud Run, kept until a minute before it ends. */
export function metadataToken(fetchFn = fetch) {
  let cached = null;
  return async () => {
    if (cached && cached.until > Date.now() + 60_000) return cached.token;
    const response = await fetchFn(TOKEN_URL, { headers: { "Metadata-Flavor": "Google" } });
    if (!response.ok) throw new Error(`no access token (status ${response.status})`);
    const body = await response.json();
    cached = { token: body.access_token, until: Date.now() + (Number(body.expires_in) || 300) * 1000 };
    return cached.token;
  };
}

/**
 * The backup of one database file in one bucket object.
 *   restore()            before the database is opened: "restored", "empty" (no copy yet) or "failed" (uploads stay off)
 *   save(db, { force })  a full copy now, when something changed since the last one: "saved", "unchanged", "off"
 *   soon(db)             a copy shortly (several calls make one); start(db, seconds) also copies on a timer
 *   finish(db)           the last copy, when the server is told to stop
 */
export function createBackup({ bucket, object = "gift-concierge.sqlite", file, token, fetchFn = fetch, log = console, retryMs = 500 }) {
  const media = `https://storage.googleapis.com/storage/v1/b/${enc(bucket)}/o/${enc(object)}?alt=media`;
  const upload = `https://storage.googleapis.com/upload/storage/v1/b/${enc(bucket)}/o?uploadType=media&name=${enc(object)}`;
  let canSave = false, lastChanges = null, running = null, timer = null, soonTimer = null;
  const state = { restored: null, saves: 0, lastSavedAt: null, lastError: null, bytes: 0 };

  async function restore() {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetchFn(media, { headers: { authorization: `Bearer ${await token()}` } });
        if (response.status === 404) { canSave = true; return (state.restored = "empty"); }
        if (!response.ok) throw new Error(`status ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length < 100 || bytes.subarray(0, 15).toString("latin1") !== "SQLite format 3") throw new Error("what came back is not a database");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        for (const extra of ["", "-journal", "-wal", "-shm"]) fs.rmSync(file + extra, { force: true });
        fs.writeFileSync(file, bytes);
        canSave = true; state.bytes = bytes.length;
        return (state.restored = "restored");
      } catch (error) {
        state.lastError = error.message;
        log.warn(`Backup: could not fetch the saved data (attempt ${attempt} of 3): ${error.message}`);
        if (attempt < 3) await sleep(retryMs * attempt);
      }
    }
    return (state.restored = "failed");
  }

  async function copyNow(db, changes) {
    const tmp = `${file}.copy-${process.pid}`;
    fs.rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);  // a whole, consistent copy, whatever is being written
    let bytes;
    try { bytes = fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
    const response = await fetchFn(upload, { method: "POST", headers: { authorization: `Bearer ${await token()}`, "content-type": "application/x-sqlite3" }, body: bytes });
    if (!response.ok) throw new Error(`upload status ${response.status}`);
    lastChanges = changes; state.saves++; state.lastSavedAt = Date.now(); state.bytes = bytes.length; state.lastError = null;
  }
  const changesOf = db => Number(db.prepare("SELECT total_changes() AS n").get().n);

  async function save(db, { force = false } = {}) {
    if (!canSave) return "off";
    if (running) { await running.catch(() => {}); }  // one copy at a time; then look again
    const changes = changesOf(db);
    if (!force && changes === lastChanges) return "unchanged";
    running = copyNow(db, changes);
    try { await running; return "saved"; }
    catch (error) { state.lastError = error.message; log.warn(`Backup: the copy was not saved: ${error.message}`); return "failed"; }
    finally { running = null; }
  }
  function soon(db, ms = 1500) {
    if (!canSave || soonTimer) return;
    soonTimer = setTimeout(() => { soonTimer = null; save(db); }, ms);
    soonTimer.unref?.();
  }
  function start(db, seconds = 10) {
    if (!canSave || timer) return;
    lastChanges = null;  // the first tick saves what start-up wrote
    timer = setInterval(() => { save(db); }, Math.max(2, seconds) * 1000);
    timer.unref?.();
  }
  async function finish(db, withinMs = 8000) {
    if (timer) { clearInterval(timer); timer = null; }
    if (soonTimer) { clearTimeout(soonTimer); soonTimer = null; }
    return Promise.race([save(db), sleep(withinMs).then(() => "timeout")]);
  }
  return { restore, save, soon, start, finish, state, get canSave() { return canSave; } };
}
