// SQLite storage for the demo. One file; every table hangs off a user so "delete my data" is one cascade.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseDateText } from "./calendar.mjs";

const schema = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS recipients (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, relationship TEXT, age INTEGER, age_recorded_on TEXT, gender TEXT,
  has_card INTEGER NOT NULL DEFAULT 0, card_style TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS gift_sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER REFERENCES recipients(id) ON DELETE SET NULL,
  brief_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running',
  use_card INTEGER NOT NULL DEFAULT 1, fresh_mode INTEGER NOT NULL DEFAULT 0,
  source TEXT, usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content_json TEXT NOT NULL, display_text TEXT,
  phase TEXT NOT NULL DEFAULT 'main', ui_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS recommendations (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, payload_json TEXT NOT NULL, change_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS session_products (
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, product_json TEXT NOT NULL, detailed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, item_id)
);
-- Step 34: for each product a chat's rising-keyword search returned, the keyword and its place in Walmart's best-seller
-- order (1 to 25). Kept beside the chat's products, never inside the product the tools return to the model.
CREATE TABLE IF NOT EXISTS session_trends (
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, topic TEXT NOT NULL, position INTEGER NOT NULL, growth_pct REAL, window_end TEXT, checked_on TEXT,
  PRIMARY KEY (session_id, item_id)
);
-- Step 41: a photo sent while the questions are still being answered, kept until the first search uses it (then removed).
CREATE TABLE IF NOT EXISTS session_photos (
  session_id INTEGER PRIMARY KEY REFERENCES gift_sessions(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS item_feedback (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, signal TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER REFERENCES recipients(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES gift_sessions(id) ON DELETE SET NULL,
  item_id TEXT NOT NULL, title TEXT NOT NULL, price REAL, occasion TEXT, image TEXT, url TEXT,
  chosen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS card_entries (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER REFERENCES recipients(id) ON DELETE CASCADE,
  section TEXT NOT NULL, value TEXT NOT NULL, source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  session_id INTEGER REFERENCES gift_sessions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS greeting_messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES gift_sessions(id) ON DELETE CASCADE,
  occasion TEXT NOT NULL, style TEXT NOT NULL, body TEXT NOT NULL, item_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS api_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);
-- Step 23: a connected Gmail (the refresh token only, encrypted) and a count of cards emailed. mail_log never holds an
-- address or any content: a row is one message sent, for the daily limits.
CREATE TABLE IF NOT EXISTS mail_accounts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, email TEXT, refresh_token_enc TEXT NOT NULL,
  connected_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Step 12: the public demo's daily counts (Claude spend for the whole site; chat messages per account). Numbers only.
CREATE TABLE IF NOT EXISTS site_spend (day TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS message_log (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail_log (id INTEGER PRIMARY KEY, user_id INTEGER, session_id INTEGER, sent_at TEXT NOT NULL DEFAULT (datetime('now')), day TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_calls (day TEXT PRIMARY KEY, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // The data scripts share this file with a running server; wait briefly for a lock instead of failing.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(schema);
  // Databases created before the chat intake lack these two columns.
  const columns = new Set(db.prepare("PRAGMA table_info(messages)").all().map(c => c.name));
  if (!columns.has("phase")) db.exec("ALTER TABLE messages ADD COLUMN phase TEXT NOT NULL DEFAULT 'main'");
  if (!columns.has("ui_json")) db.exec("ALTER TABLE messages ADD COLUMN ui_json TEXT");
  // Card styles came later still; an empty style means the metal card.
  addColumn(db, "recipients", "card_style", "TEXT");
  // Step 35: a pin from a category keyword records its category: scope, and how many of its searches rose and were measured.
  addColumn(db, "session_trends", "category_scope", "TEXT");
  addColumn(db, "session_trends", "category_rising", "INTEGER");
  addColumn(db, "session_trends", "category_measured", "INTEGER");
  // Step 39: a pin that rests on Walmart's best-seller order alone (no trend keyword) says so: basis "walmart".
  addColumn(db, "session_trends", "basis", "TEXT");
  // The demo examples a new account starts with: which person or story a row came from, and whether the account got them.
  addColumn(db, "recipients", "demo", "TEXT");
  addColumn(db, "gift_sessions", "demo", "TEXT");
  addColumn(db, "users", "demo_seeded", "INTEGER NOT NULL DEFAULT 0");
  // The greeting card's picture (a key from web/assets/cards/greeting-cards.json) and its From line.
  addColumn(db, "greeting_messages", "card_key", "TEXT");
  addColumn(db, "greeting_messages", "sign_off", "TEXT");
  // Whether a greeting card was saved (the card's Save, or the one a story or a Demo chat saves): only saved cards show on
  // the recipient's preference card. Older rows with a From line were saved that way, so they count.
  if (addColumn(db, "greeting_messages", "saved", "INTEGER NOT NULL DEFAULT 0")) db.exec("UPDATE greeting_messages SET saved = 1 WHERE sign_off IS NOT NULL");
  // Whether the account's story chats have been given their preference cards (done once, at sign-in).
  addColumn(db, "users", "story_cards", "INTEGER NOT NULL DEFAULT 0");
  // The gift calendar (step 16): a Dates entry's kind and month and day, read from its words (filled in once for the
  // entries already there), and whether the account's pages follow the season.
  const kind = addColumn(db, "card_entries", "date_kind", "TEXT");
  addColumn(db, "card_entries", "date_month", "INTEGER");
  addColumn(db, "card_entries", "date_day", "INTEGER");
  if (kind) {
    const set = db.prepare("UPDATE card_entries SET date_kind = ?, date_month = ?, date_day = ? WHERE id = ?");
    for (const row of db.prepare("SELECT id, value FROM card_entries WHERE section = 'dates'").all()) {
      const d = parseDateText(row.value);
      set.run(d.kind, d.month, d.day, row.id);
    }
  }
  addColumn(db, "users", "seasonal_theme", "INTEGER NOT NULL DEFAULT 1");
  // When a greeting card was sent (step 19). Only the time: the address is never stored.
  addColumn(db, "greeting_messages", "sent_at", "TEXT");
  // The gift box (step 26): the gifts added and not yet saved ([{ itemId, bundle }], in the order added), and when the
  // chat was checked out (a demonstration: no order is placed). A chat without box_json shows its saved choice.
  addColumn(db, "gift_sessions", "box_json", "TEXT");
  addColumn(db, "gift_sessions", "checked_out_at", "TEXT");
  // Which mailbox sent a card (step 27): 'own' (the shopper's Gmail) or 'default' (the prototype's). Counts only.
  addColumn(db, "mail_log", "sender", "TEXT");
  // The greeting card's border (step 28): a key from web/assets/cards/frames.json; null means none.
  addColumn(db, "greeting_messages", "frame", "TEXT");
  // Its sticker set (step 29): a key from web/assets/cards/stickers.json; null means none.
  addColumn(db, "greeting_messages", "sticker", "TEXT");
  // A like paused for now (step 31): when, why, and when it was last resumed (a gift before that no longer pauses it).
  addColumn(db, "card_entries", "paused_at", "TEXT");
  addColumn(db, "card_entries", "pause_reason", "TEXT");
  addColumn(db, "card_entries", "resumed_at", "TEXT");
  return db;
}

/** Add a column if it is missing. Returns true when it was added. */
function addColumn(db, table, column, type) {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  if (columns.has(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  return true;
}

export const json = value => JSON.stringify(value);
export const parse = (text, fallback = null) => {
  if (text == null) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
};

export function setting(db, key, makeValue) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (row) return row.value;
  const value = makeValue();
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(key, value);
  return value;
}

export function touch(db, table, id) {
  db.prepare(`UPDATE ${table} SET updated_at = datetime('now') WHERE id = ?`).run(id);
}
