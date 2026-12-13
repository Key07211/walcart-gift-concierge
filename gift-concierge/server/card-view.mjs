// Step 31: how a recipient's preference card reads when its sections are taken together. Pure: no database and no
// clock of its own (today is passed in). The page, the assistant and the search filter all use cardView.
//
// The order when sections disagree: Avoid, then Already has, then Likes. A like can also be paused ("not now"): by
// hand or by the assistant (paused_at), by a gift of that kind given through the app, or by an Avoid phrase that
// covers it (a conflict the shopper is asked to settle).
import { PHRASE_SKIP } from "./brief.mjs";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The words of an entry: lower case, without what is in parentheses, letters and digits, 3 letters or more, no small words. */
export function entryWords(value) {
  return (String(value ?? "").toLowerCase().replace(/\([^)]*\)/g, " ").match(/[a-z0-9]+/g) || [])
    .filter(word => word.length > 2 && !PHRASE_SKIP.has(word));
}
/** The heads of an entry: its words before the first comma; an Avoid entry's phrases (commas or semicolons) each. */
export function entryHeads(value, section) {
  const text = String(value ?? "");
  const parts = section === "dislikes" ? text.split(/[,;\n]/) : [text.split(",")[0]];
  return parts.map(entryWords).filter(words => words.length);
}
/** A plural and its singular are the same word (the rule matchesExclusion uses). */
export const sameWord = (a, b) => a === b || a === `${b}s` || b === `${a}s` || a === `${b}es` || b === `${a}es`;
/** Every word of head is among words. */
export const coversWords = (head, words) => head.length > 0 && head.every(w => words.some(x => sameWord(w, x)));
/** A covers B: every head word of A is among all the words of B (each of A's phrases, for an Avoid entry). */
export function covers(a, b, sectionA = "likes") {
  const heads = entryHeads(a, sectionA), words = entryWords(b);
  return heads.length > 0 && heads.every(head => coversWords(head, words));
}

const monthYear = text => { const d = new Date(String(text ?? "").replace(" ", "T") + "Z"); return Number.isNaN(d.getTime()) ? "" : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const later = (a, b) => String(a ?? "") > String(b ?? "");  // "YYYY-MM-DD HH:MM:SS" compares as text

/**
 * The card as one view. entries: rows with id, section, value, source, status, date (created), and for step 31
 * pausedAt, pauseReason, resumedAt, dateKind, dateMonth, dateDay. today: "YYYY-MM-DD".
 * Returns { sections: { likes: [item], dislikes, owns, dates, notes }, summary: { section: { line, count, pending, ... } } }.
 * An item: { key, id, ids, section, value, entries, pending, gift, marks: { paused, pausedBy, has, hasIt, alsoInAvoid,
 * conflict } }.
 */
export function cardView(entries, today) {
  const sections = { likes: [], dislikes: [], owns: [], dates: [], notes: [] };
  // Rule 1: entries in the same section that cover each other are one item, worded as the more specific one.
  for (const e of [...entries].sort((a, b) => a.id - b.id)) {
    if (!sections[e.section]) continue;
    const list = sections[e.section];
    const joinable = e.section === "likes" || e.section === "dislikes" || e.section === "owns";
    const same = joinable && list.find(item => item.entries.some(o => covers(o.value, e.value, e.section) && covers(e.value, o.value, e.section)));
    if (same) same.entries.push(e);
    else list.push({ entries: [e] });
  }
  const rank = e => [entryWords(e.value).length, e.source === "shopper_said" ? 1 : 0, -e.id];
  const better = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? a : b; return a; };
  for (const [section, list] of Object.entries(sections)) {
    sections[section] = list.map(item => {
      const shown = item.entries.reduce(better);
      return {
        key: `${section}:${item.entries[0].id}`, id: item.entries[0].id, ids: item.entries.map(e => e.id), section, value: shown.value,
        entries: item.entries.map(e => ({ id: e.id, value: e.value, source: e.source, status: e.status, date: e.date })),
        pending: item.entries.every(e => e.status === "pending"), gift: item.entries.some(e => e.source === "gift"),
        words: [...new Set(item.entries.flatMap(e => entryWords(e.value)))], heads: entryHeads(shown.value, section),
        ...(section === "dates" ? { dateMonth: shown.dateMonth ?? null, dateDay: shown.dateDay ?? null } : {}),
        raw: item.entries, marks: {}
      };
    });
  }
  const avoids = sections.dislikes.flatMap(item => item.heads.map((head, i) => ({ item, head, phrase: String(item.value).split(/[,;\n]/).map(s => s.trim()).filter(Boolean)[i] ?? item.value })));

  // Rule 6: an owned thing and an Avoid phrase that cover each other either way.
  for (const owned of sections.owns) {
    for (const a of avoids) {
      if (coversWords(a.head, owned.words) || owned.heads.some(h => coversWords(h, a.head))) { a.item.marks.hasIt = true; owned.marks.alsoInAvoid = true; }
    }
  }
  for (const like of sections.likes) {
    const head = like.heads[0] ?? [];
    // Rule 2: an Avoid phrase covers the like (the same or broader). Rule 3 (narrower) is an exception, not a conflict.
    // Rule 7: paused by hand or by the assistant, not resumed since.
    const hand = like.raw.filter(e => e.pausedAt).sort((a, b) => (later(a.pausedAt, b.pausedAt) ? -1 : 1))[0];
    // A like already paused (by hand, or when the Avoid was added) is settled: it shows as paused, not as a conflict.
    const blocked = avoids.find(a => coversWords(a.head, like.words));
    if (blocked && !hand) like.marks.conflict = { id: blocked.item.id, ids: blocked.item.ids, value: blocked.item.value, phrase: blocked.phrase };
    const resumed = like.raw.map(e => e.resumedAt).filter(Boolean).sort().at(-1) ?? null;
    // Rule 4: a gift given through the app, of this kind, after the last resume. Rule 5: anything else owned of this kind.
    const covered = sections.owns.filter(o => coversWords(head, o.words));
    const gifts = covered.flatMap(o => o.raw.filter(e => e.source === "gift" && (!resumed || later(e.date, resumed))));
    const lastGift = gifts.sort((a, b) => (later(a.date, b.date) ? -1 : 1))[0];
    if (hand) { like.marks.paused = hand.pauseReason || "Paused"; like.marks.pausedBy = "hand"; }
    else if (lastGift) { like.marks.paused = `You gave one, ${monthYear(lastGift.date)}`.trim(); like.marks.pausedBy = "gift"; }
    const others = covered.filter(o => !o.raw.some(e => gifts.includes(e)));
    if (others.length) like.marks.has = others.map(o => o.value);
  }

  // The lines in the row of cells.
  const likes = sections.likes;
  const paused = likes.filter(l => l.marks.paused).length, toSettle = likes.filter(l => l.marks.conflict).length;
  const avoidLine = sections.dislikes.map(i => i.value).join(", ");
  const next = nextDate(sections.dates, today);
  const summary = {
    likes: { count: likes.length, paused, toSettle, line: likes.length ? `${likes.length} item${likes.length === 1 ? "" : "s"}` : "None" },
    dislikes: { count: sections.dislikes.length, line: avoidLine || "None" },
    owns: { count: sections.owns.length, line: sections.owns.length ? `${sections.owns.length} thing${sections.owns.length === 1 ? "" : "s"}` : "None" },
    dates: { count: sections.dates.length, line: next ? next.line : sections.dates.length ? `${sections.dates.length} date${sections.dates.length === 1 ? "" : "s"}` : "None", next },
    notes: { count: sections.notes.length, line: sections.notes.length ? `${sections.notes.length} note${sections.notes.length === 1 ? "" : "s"}` : "None" }
  };
  for (const [section, list] of Object.entries(sections)) summary[section].pending = list.some(i => i.pending || i.entries.some(e => e.status === "pending"));
  for (const list of Object.values(sections)) for (const item of list) { delete item.raw; }
  return { sections, summary };
}

/** The next of the card's dates from today: { id, iso, days, line: "Birthday in 10 days" }. */
function nextDate(items, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today ?? ""))) return null;
  const [y] = today.split("-").map(Number);
  let best = null;
  for (const item of items) {
    const e = item.entries[0];
    const month = item.dateMonth ?? e.dateMonth, day = item.dateDay ?? e.dateDay;
    if (!month || !day) continue;
    const iso = y2 => `${y2}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    let when = iso(y);
    if (when < today) when = iso(y + 1);
    const days = Math.round((Date.parse(`${when}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5);
    if (!best || days < best.days) {
      const name = String(item.value).split(/,| on | around /i)[0].trim() || "A date";
      best = { id: item.id, iso: when, days, line: `${name} ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}` };
    }
  }
  return best;
}

/**
 * The card's words for the search filter of a live chat (step 31, S-4), as extra phrases for exclusionPhrases: every
 * kept Avoid entry, every kept Already has entry (all its words, so "Digital watch" hides digital watches only), and
 * the head of every kept like that is paused or in conflict. Suggestions not yet kept are left out.
 */
export function cardFilterPhrases(view) {
  const kept = item => item.entries.some(e => e.status === "active");
  const keptValues = item => item.entries.filter(e => e.status === "active").map(e => e.value);
  const plain = value => entryWords(value).join(" ");
  return [
    ...view.sections.dislikes.filter(kept).flatMap(keptValues),
    ...view.sections.owns.filter(kept).flatMap(keptValues).map(plain).filter(Boolean),
    ...view.sections.likes.filter(l => kept(l) && (l.marks.paused || l.marks.conflict)).map(l => (l.heads[0] ?? []).join(" ")).filter(Boolean)
  ];
}

/** The card as the model sees it (no names): per section, the items with their marks. */
export function viewForModel(view) {
  const card = {};
  for (const [section, items] of Object.entries(view.sections)) {
    for (const item of items) {
      (card[section] ??= []).push({
        entry_id: item.id, value: item.value,
        ...(item.pending ? { unconfirmed: true } : {}),
        ...(item.marks.paused ? { paused: item.marks.paused } : {}),
        ...(item.marks.has ? { has: item.marks.has } : {}),
        ...(item.marks.conflict ? { conflicts_with_avoid: item.marks.conflict.phrase } : {}),
        ...(item.marks.hasIt ? { has_it: true } : {})
      });
    }
  }
  return card;
}

/**
 * Step 32: a chat that starts from a saved card leaves out the interests the card says not to pursue now. The heads that
 * set an interest aside: the head of every kept like that is paused or in conflict (first), then each phrase of every
 * kept Avoid item. Owned things are not among them ("Has one" stays an interest). An interest path is read by its last
 * part ("Fashion & accessories/Watches" → Watches); the free-text interest is judged part by part (commas). Suggestions
 * not yet kept are ignored. Returns { interests, customInterest, setAside: [{ label, why: "avoid" | "paused", reason }] }.
 */
export function setAsideInterests(view, interests = [], customInterest = null) {
  const kept = item => item.entries.some(e => e.status === "active");
  const heads = [];
  for (const like of view.sections.likes) {
    if (!kept(like) || !(like.marks.paused || like.marks.conflict) || !like.heads[0]) continue;
    heads.push(like.marks.conflict ? { head: like.heads[0], why: "avoid", reason: "On the Avoid list" } : { head: like.heads[0], why: "paused", reason: like.marks.paused });
  }
  for (const item of view.sections.dislikes) if (kept(item)) for (const head of item.heads) heads.push({ head, why: "avoid", reason: "On the Avoid list" });
  const setAside = [];
  const blockedBy = label => heads.find(h => coversWords(h.head, entryWords(label)));
  const keptInterests = [];
  for (const path of interests ?? []) {
    const label = String(path).split("/").pop();
    const hit = blockedBy(label);
    if (hit) setAside.push({ label, why: hit.why, reason: hit.reason }); else keptInterests.push(path);
  }
  const parts = String(customInterest ?? "").split(",").map(s => s.trim()).filter(Boolean);
  const keptParts = [];
  for (const part of parts) {
    const hit = blockedBy(part);
    if (hit) setAside.push({ label: part, why: hit.why, reason: hit.reason }); else keptParts.push(part);
  }
  return { interests: keptInterests, customInterest: keptParts.length ? keptParts.join(", ") : null, setAside };
}
