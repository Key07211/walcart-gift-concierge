// Preference cards: what we remember about a recipient (or, with no recipient, the shopper's own gifting style).
// Entries the shopper stated are active at once; entries the agent inferred wait as "pending" until confirmed.
import { interestLabel } from "./brief.mjs";
import { MONTH_NAMES, parseDateText } from "./calendar.mjs";
import { cardView, covers, coversWords, entryHeads, entryWords, sameWord, viewForModel } from "./card-view.mjs";

export const RECIPIENT_SECTIONS = ["likes", "dislikes", "owns", "dates", "notes"];
export const SHOPPER_SECTIONS = ["style", "message_sample"];
const SOURCES = new Set(["questionnaire", "shopper_said", "inferred", "button", "gift"]);
const clean = value => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 160);

export function listEntries(db, userId, recipientId, { includePending = true } = {}) {
  const statuses = includePending ? "('active','pending')" : "('active')";
  const rows = recipientId == null
    ? db.prepare(`SELECT * FROM card_entries WHERE user_id = ? AND recipient_id IS NULL AND status IN ${statuses} ORDER BY id`).all(userId)
    : db.prepare(`SELECT * FROM card_entries WHERE user_id = ? AND recipient_id = ? AND status IN ${statuses} ORDER BY id`).all(userId, recipientId);
  return rows.map(r => ({ id: r.id, section: r.section, value: r.value, source: r.source, status: r.status, date: r.created_at }));  // UTC date and time; the page shows it in the shopper's own time zone
}

/**
 * Step 31: a recipient card's entries with everything the view needs (pauses, the date's month and day), and the view.
 * today: "YYYY-MM-DD" (defaults to the server's UTC day).
 */
export function cardEntries(db, userId, recipientId) {
  return db.prepare("SELECT * FROM card_entries WHERE user_id = ? AND recipient_id IS ? AND status IN ('active','pending') ORDER BY id").all(userId, recipientId)
    .map(r => ({ id: r.id, section: r.section, value: r.value, source: r.source, status: r.status, date: r.created_at, sessionId: r.session_id ?? null,
      pausedAt: r.paused_at ?? null, pauseReason: r.pause_reason ?? null, resumedAt: r.resumed_at ?? null,
      dateKind: r.date_kind ?? null, dateMonth: r.date_month ?? null, dateDay: r.date_day ?? null }));
}
const utcToday = () => new Date().toISOString().slice(0, 10);
export function cardViewFor(db, userId, recipientId, today = utcToday()) {
  return cardView(cardEntries(db, userId, recipientId), today);
}
const itemOf = (view, entryId) => Object.values(view.sections).flat().find(item => item.ids.includes(Number(entryId))) ?? null;

/**
 * Pause (or resume) a like, with all the entries it joins: paused keeps the taste and stops gifts of that kind until it
 * is resumed. Resume sets resumed_at, so a gift given before it no longer pauses the like (a later one does).
 */
export function setPaused(db, userId, entryId, paused, reason = "") {
  const row = ownEntry(db, userId, Number(entryId));
  if (!row || row.recipient_id == null || row.section !== "likes") return { error: "only a like on a recipient's card can be paused or resumed" };
  const item = itemOf(cardViewFor(db, userId, row.recipient_id), row.id);
  const ids = item?.ids ?? [row.id];
  const set = paused
    ? db.prepare("UPDATE card_entries SET paused_at = datetime('now'), pause_reason = ?, updated_at = datetime('now') WHERE id = ?")
    : db.prepare("UPDATE card_entries SET paused_at = NULL, pause_reason = NULL, resumed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?");
  for (const id of ids) paused ? set.run(clean(reason).slice(0, 80) || "Paused for now", id) : set.run(id);
  return { ids, value: item?.value ?? row.value };
}
/** Remove an item: every entry it joins. */
export function removeItem(db, userId, entryId) {
  const row = ownEntry(db, userId, Number(entryId));
  if (!row) return { error: "entry not found" };
  const ids = row.recipient_id == null ? [row.id] : (itemOf(cardViewFor(db, userId, row.recipient_id), row.id)?.ids ?? [row.id]);
  for (const id of ids) setEntryStatus(db, userId, id, "removed");
  return { ids, value: row.value, section: row.section };
}
/** Keep an item that was a suggestion: every entry it joins. */
export function keepItem(db, userId, entryId) {
  const row = ownEntry(db, userId, Number(entryId));
  if (!row) return { error: "entry not found" };
  const ids = row.recipient_id == null ? [row.id] : (itemOf(cardViewFor(db, userId, row.recipient_id), row.id)?.ids ?? [row.id]);
  for (const id of ids) setEntryStatus(db, userId, id, "active");
  return { ids };
}

/**
 * Where an entry about to be added meets the card (step 31): the item it repeats (rule 1, it joins), or the item it
 * conflicts with (rule 2): a like that an Avoid phrase covers, or an Avoid phrase that covers kept or suggested likes.
 */
export function cardConflict(view, section, value) {
  const joins = (view.sections[section] ?? []).find(item => item.entries.some(e => covers(e.value, value, section) && covers(value, e.value, section)));
  if (section === "likes") {
    const words = entryWords(value);
    for (const item of view.sections.dislikes) {
      const phrases = String(item.value).split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
      const phrase = phrases.find(p => coversWords(entryWords(p), words));
      if (phrase) return { conflict: { id: item.id, ids: item.ids, section: "dislikes", value: item.value, phrase }, joins };
    }
  }
  if (section === "dislikes") {
    for (const head of entryHeads(value, "dislikes")) {
      const likes = view.sections.likes.filter(like => coversWords(head, like.words));
      if (likes.length) return { conflict: { id: likes[0].id, ids: likes[0].ids, section: "likes", value: likes[0].value, phrase: head.join(" "), likes: likes.map(l => ({ id: l.id, ids: l.ids, value: l.value })) }, joins };
    }
  }
  return { conflict: null, joins };
}
/** Take one phrase out of an Avoid entry ("headsets, digital watch" without "headsets"); the entry goes when none is left. */
export function removeAvoidPhrase(db, userId, item, phrase) {
  for (const id of item.ids) {
    const row = ownEntry(db, userId, id);
    if (!row) continue;
    const rest = String(row.value).split(/[,;\n]/).map(s => s.trim()).filter(p => p && p.toLowerCase() !== String(phrase).toLowerCase());
    if (rest.length && rest.length < String(row.value).split(/[,;\n]/).filter(s => s.trim()).length) editEntry(db, userId, id, rest.join(", "));
    else setEntryStatus(db, userId, id, "removed");
  }
}

/** keepRemoved: an entry the shopper removed from this card is not added back (a story's replay keeps their changes). */
export function addEntry(db, { userId, recipientId = null, section, value, source, status, sessionId = null, keepRemoved = false }) {
  const sections = recipientId == null ? SHOPPER_SECTIONS : RECIPIENT_SECTIONS;
  value = clean(value);
  if (!sections.includes(section)) return { error: `section must be one of: ${sections.join(", ")}` };
  if (!value) return { error: "value is empty" };
  if (!SOURCES.has(source)) source = "inferred";
  const same = listEntries(db, userId, recipientId).find(e => e.section === section && e.value.toLowerCase() === value.toLowerCase());
  if (same) return { entry: same, duplicate: true };
  if (keepRemoved && recipientId != null && db.prepare("SELECT 1 FROM card_entries WHERE user_id = ? AND recipient_id = ? AND section = ? AND lower(value) = lower(?) AND status = 'removed' LIMIT 1")
    .get(userId, recipientId, section, value)) return { removed: true };
  // A date's kind, month and day are read from its words, for the gift calendar.
  const date = section === "dates" ? parseDateText(value) : { kind: null, month: null, day: null };
  const info = db.prepare("INSERT INTO card_entries (user_id, recipient_id, section, value, source, status, session_id, date_kind, date_month, date_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(userId, recipientId, section, value, source, status ?? (source === "inferred" ? "pending" : "active"), sessionId, date.kind, date.month, date.day);
  return { entry: { id: Number(info.lastInsertRowid), section, value, source, status: status ?? (source === "inferred" ? "pending" : "active") } };
}

/**
 * A date added on the calendar: on a recipient's card (or, with no one chosen, the shopper's own), with its kind and
 * month and day as given. The words say it too, so the card reads well: "Our anniversary, March 3".
 */
export function addDateEntry(db, { userId, recipientId = null, label, kind, month, day }) {
  const value = clean(`${label}, ${MONTH_NAMES[month - 1]} ${day}`);
  const info = db.prepare(`INSERT INTO card_entries (user_id, recipient_id, section, value, source, status, date_kind, date_month, date_day)
    VALUES (?, ?, 'dates', ?, 'shopper_said', 'active', ?, ?, ?)`).run(userId, recipientId, value, kind, month, day);
  return { id: Number(info.lastInsertRowid), value };
}

function ownEntry(db, userId, entryId) {
  return db.prepare("SELECT * FROM card_entries WHERE id = ? AND user_id = ?").get(entryId, userId);
}

export function setEntryStatus(db, userId, entryId, status) {
  const row = ownEntry(db, userId, entryId);
  if (!row) return { error: "entry not found" };
  db.prepare("UPDATE card_entries SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, entryId);
  return { entry: { ...row, status } };
}

export function editEntry(db, userId, entryId, value) {
  const row = ownEntry(db, userId, entryId);
  value = clean(value);
  if (!row) return { error: "entry not found" };
  if (!value) return { error: "value is empty" };
  db.prepare("UPDATE card_entries SET value = ?, updated_at = datetime('now') WHERE id = ?").run(value, entryId);
  if (row.section === "dates") {
    const date = parseDateText(value);
    db.prepare("UPDATE card_entries SET date_kind = ?, date_month = ?, date_day = ? WHERE id = ?").run(date.kind, date.month, date.day, entryId);
  }
  return { entry: { ...row, value } };
}

/**
 * Step 32, for the assistant's adds to a recipient's card. Returns an error the model can read, or null.
 * - A like it inferred from this chat's own gift (one of this chat's gift entries is covered by the like's head).
 * - A note that only says who they are: all its words are their relationship, their age, their gender, or "age",
 *   "aged", "year", "years", "old".
 */
export function cardWriteGuard(db, { userId, recipientId, sessionId, section, value, source }) {
  if (section === "likes" && source === "inferred" && sessionId != null) {
    const head = entryHeads(value, "likes")[0];
    const gifts = db.prepare("SELECT value FROM card_entries WHERE session_id = ? AND source = 'gift' AND status != 'removed' AND user_id = ? AND recipient_id = ?").all(sessionId, userId, recipientId);
    const gift = head && gifts.find(g => coversWords(head, entryWords(g.value)));
    if (gift) return `This like comes from the gift just chosen ("${gift.value}"), which is already under Already has. Do not add it.`;
  }
  if (section === "notes") {
    const row = db.prepare("SELECT * FROM recipients WHERE id = ? AND user_id = ?").get(recipientId, userId);
    if (row) {
      const tokens = [...new Set([...entryWords(value), ...(String(value).match(/\d+/g) || [])])];
      const known = [...entryWords(row.relationship), ...(String(row.relationship ?? "").toLowerCase().match(/[a-z]+/g) || []),
        ...entryWords(row.gender), String(row.age ?? ""), String(currentAge(row) ?? ""), "age", "aged", "year", "years", "old"].filter(Boolean);
      if (tokens.length && tokens.every(word => known.some(k => sameWord(word, k)))) return "The card already keeps their age and relationship. Do not add them.";
    }
  }
  return null;
}

/** Apply a batch of changes from the agent. Returns what happened to each, for the UI and for the model. */
export function applyChanges(db, { userId, recipientId, sessionId, changes }) {
  return (Array.isArray(changes) ? changes : []).slice(0, 12).map(change => {
    const source = change.source === "shopper_said" ? "shopper_said" : "inferred";
    if (change.op === "add") {
      // Step 32: two things the card already knows are refused, so nothing is written twice.
      const guard = recipientId != null ? cardWriteGuard(db, { userId, recipientId, sessionId, section: change.section, value: clean(change.value), source }) : null;
      if (guard) return { op: "add", error: guard };
      // Step 31: an add that Avoid and Likes would disagree about is refused, naming the entry in the way.
      if (recipientId != null && (change.section === "likes" || change.section === "dislikes")) {
        const { conflict } = cardConflict(cardViewFor(db, userId, recipientId), change.section, clean(change.value));
        if (conflict) {
          return { op: "add", error: conflict.section === "dislikes"
            ? `Avoid already has "${conflict.phrase}" (entry_id ${conflict.id}), which covers this like. Remove that Avoid entry first, or ask the shopper.`
            : `Likes has "${conflict.value}" (entry_id ${conflict.id}), which this Avoid phrase covers. Pause that like (op "pause") or remove it first, or ask the shopper.` };
        }
      }
      const result = addEntry(db, { userId, recipientId, section: change.section, value: change.value, source, sessionId });
      return result.error ? { op: "add", error: result.error } : { op: "add", ...result.entry, duplicate: Boolean(result.duplicate) };
    }
    const entryId = Number(change.entry_id);
    const row = Number.isInteger(entryId) ? ownEntry(db, userId, entryId) : null;
    if (!row || (row.recipient_id ?? null) !== (recipientId ?? null)) return { op: change.op, error: "entry_id not found on this card" };
    if (change.op === "remove") {
      const removed = removeItem(db, userId, entryId);
      return { op: "remove", id: entryId, ids: removed.ids, section: row.section, value: row.value };
    }
    if (change.op === "pause" || change.op === "resume") {
      const result = setPaused(db, userId, entryId, change.op === "pause", change.value);
      return result.error ? { op: change.op, error: result.error } : { op: change.op, id: entryId, ids: result.ids, section: row.section, value: result.value, ...(change.op === "pause" ? { reason: clean(change.value).slice(0, 80) || "Paused for now" } : {}) };
    }
    if (change.op === "edit") {
      const result = editEntry(db, userId, entryId, change.value);
      return result.error ? { op: "edit", error: result.error } : { op: "edit", id: entryId, section: row.section, value: result.entry.value, previous: row.value };
    }
    return { op: change.op, error: "op must be add, remove, edit, pause or resume" };
  });
}

export function giftHistory(db, userId, recipientId) {
  if (recipientId == null) return [];
  return db.prepare("SELECT item_id, title, price, occasion, image, url, chosen_at FROM gifts WHERE user_id = ? AND recipient_id = ? ORDER BY chosen_at DESC").all(userId, recipientId)
    .map(g => ({ itemId: g.item_id, title: g.title, price: g.price, occasion: g.occasion, image: g.image, url: g.url, date: g.chosen_at }));
}

/** Age is stored with the day it was recorded, so the card stays right next year. */
export function currentAge(recipient, today = new Date()) {
  if (recipient?.age == null) return null;
  const recorded = recipient.age_recorded_on ? new Date(recipient.age_recorded_on) : today;
  return recipient.age + Math.max(0, Math.floor((today - recorded) / (365.25 * 24 * 3600 * 1000)));
}

/** The card as the model sees it: no name, grouped by section, with entry ids so it can edit them. */
export function cardForModel(db, userId, recipientId) {
  // Step 31: a recipient's card as the view reads it: joined items with their marks (paused, has, conflicts_with_avoid,
  // has_it). Entry words and marks only, never a name.
  if (recipientId != null) return viewForModel(cardViewFor(db, userId, recipientId));
  // The shopper's own card goes only as their gifting style: dates they keep for themselves on the calendar stay here.
  const entries = listEntries(db, userId, recipientId).filter(e => recipientId != null || SHOPPER_SECTIONS.includes(e.section));
  const card = {};
  for (const entry of entries) {
    (card[entry.section] ??= []).push({ entry_id: entry.id, value: entry.value, ...(entry.status === "pending" ? { unconfirmed: true } : {}) });
  }
  return card;
}

/**
 * First draft of a recipient card from the questionnaire. Everything starts pending until the shopper saves it. A story's
 * own card (story: true) takes them at once, and never adds back what the shopper removed from it; owns is what the
 * story says the recipient already has (only a story gives it; an ordinary chat's free text is not read for it).
 */
export function draftFromAnswers(db, { userId, recipientId, sessionId, answers, story = false, owns = [] }) {
  const add = (section, value, source = "questionnaire") =>
    addEntry(db, { userId, recipientId, section, value, source, status: story ? "active" : "pending", sessionId, keepRemoved: story });
  for (const thing of owns) add("owns", thing);
  for (const path of answers.interests ?? []) add("likes", interestLabel(path) === path ? path : `${interestLabel(path)} (${path.split("/")[0]})`);
  if (answers.custom_interest) add("likes", answers.custom_interest);
  if (answers.preferences) add("notes", answers.preferences);
  if (answers.exclusions) add("dislikes", answers.exclusions);
  // Step 32: one birthday. The delivery date's "Birthday around …" is left out when the card already has a birthday
  // (any date entry not removed that reads as one). A story's card as before.
  const hasBirthday = !story && recipientId != null && db.prepare("SELECT value, date_kind FROM card_entries WHERE user_id = ? AND recipient_id = ? AND section = 'dates' AND status != 'removed'")
    .all(userId, recipientId).some(e => e.date_kind === "birthday" || parseDateText(e.value).kind === "birthday");
  if (answers.occasion === "Birthday" && !hasBirthday && /^\d{4}-\d{2}-\d{2}$/.test(answers.delivery_deadline ?? "")) {
    add("dates", `Birthday around ${new Date(answers.delivery_deadline + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}`);
  }
}

/** A product's short name, as card entries use it: the part before the first comma or dash, at most 70 characters. */
export const productShortName = name => String(name ?? "").split(/,| - | – /)[0].slice(0, 70);

/**
 * What a chat gave goes under "Already has": one entry per chosen product (source "gift"), in place of what this chat
 * added before. Pending until the shopper saves the card; a story's own card takes them at once and keeps removals.
 */
export function draftFromGifts(db, { userId, recipientId, sessionId, names, story = false }) {
  forgetGiftEntries(db, sessionId);
  for (const name of names) addEntry(db, { userId, recipientId, section: "owns", value: name, source: "gift", status: story ? "active" : "pending", sessionId, keepRemoved: story });
}
/** A chat's "gift" entries go with it (chosen again, replaced or deleted). One the shopper removed stays as a removal. */
export function forgetGiftEntries(db, sessionId) {
  db.prepare("DELETE FROM card_entries WHERE session_id = ? AND source = 'gift' AND status != 'removed'").run(sessionId);
}

/** Turn card-button clicks from the session into card entries. */
export function draftFromFeedback(db, { userId, recipientId, sessionId }) {
  const rows = db.prepare(`SELECT f.signal, p.product_json FROM item_feedback f
    JOIN session_products p ON p.session_id = f.session_id AND p.item_id = f.item_id WHERE f.session_id = ? ORDER BY f.id`).all(sessionId);
  for (const row of rows) {
    const product = JSON.parse(row.product_json);
    const short = productShortName(product.name);
    if (row.signal === "owns") addEntry(db, { userId, recipientId, section: "owns", value: short, source: "button", status: "pending", sessionId });
    if (row.signal === "like" && product.category) addEntry(db, { userId, recipientId, section: "likes", value: product.category, source: "button", status: "pending", sessionId });
  }
}

export function confirmPending(db, userId, recipientId) {
  db.prepare("UPDATE card_entries SET status = 'active', updated_at = datetime('now') WHERE user_id = ? AND recipient_id IS ? AND status = 'pending'").run(userId, recipientId);
  if (recipientId != null) db.prepare("UPDATE recipients SET has_card = 1, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(recipientId, userId);
}
