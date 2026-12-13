// The gift calendar (step 16): holiday dates by year, personal dates read from text, and the seasonal theme.
// Dates are plain "YYYY-MM-DD" strings, worked out in UTC so no time zone shifts them.

const DAY = 86_400_000;
const pad = n => String(n).padStart(2, "0");
const utc = iso => Date.parse(`${iso}T00:00:00Z`);
export const isoOf = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
export const addDays = (iso, days) => new Date(utc(iso) + days * DAY).toISOString().slice(0, 10);
export const daysFrom = (fromIso, toIso) => Math.round((utc(toIso) - utc(fromIso)) / DAY);
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Today in the United States Pacific time zone (the stories' dates are Pacific too). */
export function pacificToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Western (Gregorian) Easter Sunday of a year, by the anonymous Gregorian algorithm. */
export function easterDate(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return isoOf(year, Math.floor(n / 31), (n % 31) + 1);
}

/**
 * A holiday's date in a year, or null when its rule gives none that year. Rules (step 16, step 21):
 * - a fixed day: { month, day }
 * - the nth weekday of a month: { month, weekday, nth } (weekday 0 is Sunday)
 * - the last weekday of a month: { month, weekday, last: true }
 * - Western Easter: { easter: true }
 * - days after another rule: { offset: { of, days } }, where `of` is another holiday's id (looked up in `all`) or a rule
 * - a table by year: { dates: { "2026": "02-17", ... } } (no date in a year not listed)
 */
export function holidayDate(holiday, year, all = []) {
  if (holiday.dates) { const md = holiday.dates[String(year)]; return md ? `${year}-${md}` : null; }
  if (holiday.easter) return easterDate(year);
  if (holiday.offset) {
    const base = typeof holiday.offset.of === "string" ? all.find(h => h.id === holiday.offset.of) : holiday.offset.of;
    const date = base && base !== holiday ? holidayDate(base, year, all) : null;
    return date ? addDays(date, holiday.offset.days) : null;
  }
  if (holiday.day) return isoOf(year, holiday.month, holiday.day);
  if (holiday.last) {
    const lastDay = daysInMonth(year, holiday.month), lastWeekday = new Date(Date.UTC(year, holiday.month - 1, lastDay)).getUTCDay();
    return isoOf(year, holiday.month, lastDay - ((lastWeekday - holiday.weekday + 7) % 7));
  }
  const first = new Date(Date.UTC(year, holiday.month - 1, 1)).getUTCDay();
  return isoOf(year, holiday.month, 1 + ((holiday.weekday - first + 7) % 7) + (holiday.nth - 1) * 7);
}

/** Every holiday falling between two dates (inclusive). A minor one (step 21) says so. */
export function holidaysBetween(holidays, fromIso, toIso) {
  const out = [];
  for (let year = Number(fromIso.slice(0, 4)); year <= Number(toIso.slice(0, 4)); year++) {
    for (const h of holidays) {
      const date = holidayDate(h, year, holidays);
      if (date && date >= fromIso && date <= toIso) out.push({ id: h.id, name: h.name, theme: h.theme ?? null, occasion: h.occasion ?? null, date, ...(h.minor ? { minor: true } : {}) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || Number(Boolean(a.minor)) - Number(Boolean(b.minor)));
}
/** The five major holidays only: the minor ones never give a theme, a banner, a reminder or a Coming up line. */
export const majorHolidays = holidays => holidays.filter(h => !h.minor);

/** The next time a yearly date comes round, on or after a day. February 29 falls on the 28th in other years. */
export function nextOccurrence(month, day, fromIso) {
  const year = Number(fromIso.slice(0, 4));
  const at = y => isoOf(y, month, Math.min(day, daysInMonth(y, month)));
  return at(year) >= fromIso ? at(year) : at(year + 1);
}
/** A yearly date's occurrences between two dates (inclusive). */
export function occurrencesBetween(month, day, fromIso, toIso) {
  const out = [];
  for (let y = Number(fromIso.slice(0, 4)); y <= Number(toIso.slice(0, 4)); y++) {
    const date = isoOf(y, month, Math.min(day, daysInMonth(y, month)));
    if (date >= fromIso && date <= toIso) out.push(date);
  }
  return out;
}

export const DATE_KINDS = ["birthday", "anniversary", "wedding", "graduation", "other"];
const KIND_THEME = { birthday: "birthday", anniversary: "anniversary", wedding: "wedding", graduation: "graduation" };
const KIND_OCCASION = { birthday: "Birthday", anniversary: "Anniversary", wedding: "Wedding", graduation: "Graduation", other: "Other" };
export const kindTheme = kind => KIND_THEME[kind] ?? null;
export const kindOccasion = kind => KIND_OCCASION[kind] ?? "Other";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * What kind of date an entry's words describe and on which month and day: "Birthday around December 10" gives
 * { kind: "birthday", month: 12, day: 10 }. Words with no date give month and day null (the entry stays off the calendar).
 */
export function parseDateText(text) {
  const t = String(text ?? "").toLowerCase();
  const kind = /\bbirthday|\bb-?day\b/.test(t) ? "birthday" : /anniversary/.test(t) ? "anniversary" : /wedding/.test(t) ? "wedding" : /graduat/.test(t) ? "graduation" : "other";
  const name = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
  let month = null, day = null, m;
  if ((m = new RegExp(`\\b${name}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(t))) { month = MONTHS.indexOf(m[1].slice(0, 3)) + 1; day = Number(m[2]); }
  else if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${name}\\b`).exec(t))) { month = MONTHS.indexOf(m[2].slice(0, 3)) + 1; day = Number(m[1]); }
  else if ((m = /\b(\d{1,2})\/(\d{1,2})\b/.exec(t))) { month = Number(m[1]); day = Number(m[2]); }  // US order: month/day
  if (!month || month > 12 || !day || day > daysInMonth(2024, month)) { month = null; day = null; }
  return { kind, month, day };
}

/**
 * The seasonal theme for a day. Candidates: the holidays (from 14 days before, Christmas from 1 December, to the day)
 * and personal dates of a kind with a theme (from 7 days before to the day). The nearest wins; on the same day a
 * personal date wins. Returns null when nothing is near.
 */
export function seasonalPick({ today, holidays, personal }) {
  const candidates = [];
  for (const h of majorHolidays(holidays)) {
    for (const year of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) {
      const date = holidayDate(h, year, holidays);
      if (!date) continue;
      const start = h.from ? isoOf(year, h.from.month, h.from.day) : addDays(date, -14);
      if (today >= start && today <= date) candidates.push({ kind: "holiday", id: h.id, theme: h.theme, label: h.name, name: h.name, occasion: h.occasion, date, days: daysFrom(today, date) });
    }
  }
  for (const p of personal) {
    const theme = kindTheme(p.kind);
    if (!theme || !p.month || !p.day) continue;
    const date = nextOccurrence(p.month, p.day, today);
    if (daysFrom(today, date) <= 7) candidates.push({ kind: "personal", theme, label: p.label, occasion: kindOccasion(p.kind), dateKind: p.kind, date, days: daysFrom(today, date), recipientId: p.recipientId ?? null, name: p.name ?? null, entryId: p.entryId });
  }
  candidates.sort((a, b) => a.days - b.days || (a.kind === "personal" ? -1 : 1) - (b.kind === "personal" ? -1 : 1));
  return candidates[0] ?? null;
}
