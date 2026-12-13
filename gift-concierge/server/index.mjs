// HTTP server: login, questionnaire, gift sessions with live progress, preference cards, greeting messages.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { config, loadQuestionnaire } from "./config.mjs";
import { json, openDb, parse, setting } from "./db.mjs";
import { createBackup, metadataToken } from "./backup.mjs";
import { createWalmart } from "./walmart.mjs";
import { missingRequired } from "./brief.mjs";
import { addUsage, AgentUnavailable, buildFirstMessage, createClaudeClient, fillReserveReasons, preSearch, recordTiming, recordUsage, refreshSide, rulesSelection, runAgent, screenNote, withPreSearch } from "./agent.mjs";
import { allFieldSpecs, applyAnswers, intakeTurn, openIntake, saveUi, storyScript } from "./intake.mjs";
import { isEligibleTrend, loadResearch, trendFlagOf, trendIsCurrent, withCategorySignals } from "./research.mjs";
import { applyAdjustment, rescueSelection, RESCUE_LINES } from "./rescue.mjs";
import { isBannedProduct, validateAnswers } from "./brief.mjs";
import { deliveryNote, deliveryPlan } from "./delivery.mjs";
import { artKey, cardKeyFor, createRunContext, saveRecommendations } from "./tools.mjs";
import {
  addEntry, confirmPending, currentAge, draftFromAnswers, draftFromFeedback, draftFromGifts, editEntry, forgetGiftEntries, giftHistory, listEntries,
  addDateEntry, productShortName, setEntryStatus, cardViewFor, cardConflict, setPaused, removeItem, keepItem, removeAvoidPhrase
} from "./cards.mjs";
import { setAsideInterests } from "./card-view.mjs";
import { createMomentum, loadTrendTable } from "./trends.mjs";
import { openSnapshot } from "./snapshot.mjs";
import { buildMessage, cardJpeg, createGoogle, displayName, GMAIL_SCOPES, mailSettings, seal, singleAddress, subjectFor, unseal } from "./mail.mjs";
import { isExampleAddress } from "../web/mail.js";
import { ACCESS_PAGE, accessCodeEnd, clientIp, cookieFlags, createAccessGate } from "./access.mjs";
import { INTAKE_DEFAULTS } from "./intake.mjs";
import {
  addDays, DATE_KINDS, daysFrom, holidaysBetween, kindOccasion, majorHolidays, kindTheme, nextOccurrence, occurrencesBetween, pacificToday, seasonalPick
} from "./calendar.mjs";

const shortName = name => String(name).split(/,| - | – /)[0].slice(0, 70);

/** The concierge's closing line once the card is sent (step 19), by occasion. No name: "Your gift …". */
const CLOSING_WISH = {
  "birthday": "I hope it's a very happy birthday.", "christmas": "Merry Christmas to you both.", "mother's day": "I hope she feels very loved.",
  "father's day": "I hope he feels very appreciated.", "valentine's day": "I hope it's a lovely day.", "anniversary": "I hope it's a lovely day.", "wedding": "I hope it's a lovely day."
};
export function closingLine({ occasion, name = null, onCard = false }) {
  const wish = CLOSING_WISH[String(occasion ?? "").toLowerCase()] ?? "I hope it makes their day.";
  const whose = name ? `${name}'s gift` : "Your gift";
  return `All set. ${whose} is packed and the card is on its way. ${wish}${name && onCard ? ` Both are saved on ${name}'s preference card for next time.` : ""}`;
}
/** What the model keeps of that turn: no name, no address. */
export const CLOSING_FOR_MODEL = "The shopper sent the card and I closed the chat with a short goodbye.";

/** Prepared story runs from data/story-runs.json (see scripts/build-story-data.mjs), re-read when the file changes. */
export function storyRunsFromFile(file) {
  let cache = { mtime: 0, runs: null };
  return () => {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (mtime !== cache.mtime) cache = { mtime, runs: JSON.parse(fs.readFileSync(file, "utf8")).stories ?? null };
    } catch { cache = { mtime: 0, runs: null }; }
    return cache.runs;
  };
}

export function createApp({ db, walmart, client = null, momentum, trendTable = [], research = { trends: [], concepts: [], stories: [] }, questionnaire, settings = config, storyRuns = () => null,
  // Step 23: Gmail. mail: settings from the environment; google: its endpoints (tests pass fakes).
  mail = mailSettings(), google = createGoogle(),
  snapshot = openSnapshot(settings.snapshotFile ?? config.snapshotFile),
  // "Today" for the calendar and the seasonal theme: Pacific time, or a fixed day (tests, and TODAY= for a check by hand).
  today = () => (/^\d{4}-\d{2}-\d{2}$/.test(settings.today ?? "") ? settings.today : pacificToday()),
  // Step 37: the clock the access code's end is checked against (tests fix it).
  now = Date.now }) {
  // Step 35: the team's category signals ride on the trend table: a keyword measured in a rising category becomes eligible.
  if (!trendTable.categorySignals) trendTable = withCategorySignals(trendTable, research.categorySignals ?? []);
  const categorySignals = trendTable.categorySignals ?? [];
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);  // the client's address is read from X-Forwarded-For by hand (access.mjs, clientIp)
  // Step 12: the cookie secret comes from the environment online (the database is emptied on every restart there).
  const secret = settings.cookieSecret || setting(db, "cookie_secret", () => crypto.randomBytes(32).toString("hex"));
  const publicMode = Boolean(settings.publicMode), caps = settings.caps ?? config.caps;

  // ---- host settings and the public demo's gate (step 12) -------------------
  if (publicMode) {
    // Not for search engines: every answer says so, and robots.txt turns everything away.
    app.use((_req, res, next) => { res.setHeader("X-Robots-Tag", "noindex, nofollow"); next(); });
  }
  // For the platform's health check: no outside service is asked.
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  if (publicMode) {
    app.get("/robots.txt", (_req, res) => res.type("text/plain").send("User-agent: *\nDisallow: /\n"));
  }
  const gate = publicMode && settings.accessCode ? createAccessGate({ code: settings.accessCode, secret }) : null;
  // Step 37 (O-1): from ACCESS_CODE_UNTIL on, the gate lets everything through. Checked on every request against the clock,
  // so nothing restarts; an unreadable time is "no end".
  const codeUntil = accessCodeEnd(settings.accessCodeUntil);
  const gateOpen = () => codeUntil != null && now() >= codeUntil;
  if (gate) {
    app.get("/access", (_req, res) => (gateOpen() ? res.redirect(302, "/") : res.set("cache-control", "no-store").type("html").send(ACCESS_PAGE)));
    app.post("/api/access", express.json({ limit: "4kb" }), (req, res) => {
      if (gateOpen()) return res.json({ ok: true });
      const result = gate.attempt(req, req.body?.code);
      if (result.cookie) res.setHeader("set-cookie", `gc_access=${result.cookie}; ${cookieFlags(req, 30 * 86400)}`);
      res.status(result.status).json(result.body);
    });
    // Everything else needs the access cookie: an API answers 401, a page goes to the access page, a file is refused.
    app.use((req, res, next) => {
      if (gateOpen() || gate.has(req)) return next();
      if (req.path.startsWith("/api/")) return res.status(401).json({ code: "ACCESS", message: "Enter the access code first." });
      const page = req.method === "GET" && !/\.[a-z0-9]+$/i.test(req.path);
      if (page) return res.redirect(302, `/access${req.originalUrl && req.originalUrl !== "/" ? `?next=${encodeURIComponent(req.originalUrl)}` : ""}`);
      return res.status(401).type("text/plain").send("Enter the access code first.");
    });
  }
  app.use(express.json({ limit: "6mb" }));

  // ---- login -------------------------------------------------------------
  const sign = userId => `${userId}.${crypto.createHmac("sha256", secret).update(String(userId)).digest("hex")}`;
  function currentUser(req) {
    const cookie = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith("gc="));
    const [id, mac] = (cookie ? cookie.slice(3) : "").split(".");
    if (!id || !mac || sign(id) !== `${id}.${mac}`) return null;
    return db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(Number(id)) ?? null;
  }
  const requireUser = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) return res.status(401).json({ code: "NOT_SIGNED_IN" });
    next();
  };

  const newAccounts = new Map();  // ip -> creation times in the last hour (the public demo's cap)
  app.post("/api/login", (req, res) => {
    const identifier = String(req.body?.identifier ?? "").trim().slice(0, 120);
    if (identifier.length < 2) return res.status(400).json({ code: "INVALID_LOGIN", message: "Enter a name or an email address." });
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier);
    if (publicMode) {
      // The public demo (step 12): every sign-in is a new account, never found again by name or address; the cookie is
      // the only way back. No address is kept.
      const ip = clientIp(req), hourAgo = Date.now() - 3_600_000;
      const recent = (newAccounts.get(ip) ?? []).filter(t => t > hourAgo);
      if (recent.length >= caps.accountsPerIpPerHour) return res.status(429).json({ code: "TOO_MANY_ACCOUNTS", message: "I'm sorry, too many new accounts were made from here in the last hour. Please try again a little later." });
      newAccounts.set(ip, [...recent, Date.now()]);
      const name = (isEmail ? identifier.split("@")[0] : identifier).slice(0, 60);
      const fresh = { id: Number(db.prepare("INSERT INTO users (name, email) VALUES (?, NULL)").run(name).lastInsertRowid), name, email: null };
      seedDemo(fresh); storyCards(fresh); storyCardEntries(fresh);
      res.setHeader("set-cookie", `gc=${sign(fresh.id)}; ${cookieFlags(req, 2592000)}`);
      return res.json({ user: fresh });
    }
    let user = isEmail
      ? db.prepare("SELECT * FROM users WHERE email = ?").get(identifier.toLowerCase())
      : db.prepare("SELECT * FROM users WHERE email IS NULL AND lower(name) = lower(?)").get(identifier);
    if (!user) {
      const name = isEmail ? identifier.split("@")[0] : identifier;
      const info = db.prepare("INSERT INTO users (name, email) VALUES (?, ?)").run(name, isEmail ? identifier.toLowerCase() : null);
      user = { id: Number(info.lastInsertRowid), name, email: isEmail ? identifier.toLowerCase() : null };
    }
    seedDemo(user);
    storyCards(user);
    storyCardEntries(user);
    res.setHeader("set-cookie", `gc=${sign(user.id)}; ${cookieFlags(req, 2592000)}`);
    res.json({ user: { id: user.id, name: user.name, email: user.email } });
  });
  app.post("/api/logout", (req, res) => {
    res.setHeader("set-cookie", `gc=; ${cookieFlags(req, 0)}`);
    res.json({ ok: true });
  });
  app.get("/api/me", (req, res) => {
    const user = currentUser(req);
    if (user) { seedDemo(user); storyCards(user); storyCardEntries(user); }
    // The seasonal theme (step 16): the home, calendar, card pages and My data follow it while it is on.
    res.json({ user, agent: client ? { model: settings.model } : null, walmartConfigured: walmart.configured,
      publicMode,
      // Step 37 (O-2): the page signs a new visitor in with this name (POST /api/login), unless this browser signed out.
      autoLoginName: publicMode && settings.autoLoginName ? settings.autoLoginName : null,
      // Step 37 (O-4): the questionnaire's controls may be sent empty; what is left empty takes its default.
      intakeDefaults: publicMode && Boolean(settings.intakeDefaults),
      // Step 40: the data outlives a restart (a backup bucket is set), so the footer does not say it is cleared.
      dataKept: publicMode && Boolean(settings.backup?.bucket),
      seasonalOn: user ? seasonalOn(user.id) : true, seasonal: user ? seasonalFor(user.id) : null, today: today(),
      mail: user ? mailStatus(user.id) : { available: mail.available, connected: false, email: null, leftToday: 0 } });
  });
  // The account's settings. So far one: whether the pages follow the season.
  app.patch("/api/me", requireUser, (req, res) => {
    if (typeof req.body?.seasonalTheme !== "boolean") return res.status(400).json({ code: "INVALID_SETTING" });
    db.prepare("UPDATE users SET seasonal_theme = ? WHERE id = ?").run(req.body.seasonalTheme ? 1 : 0, req.user.id);
    res.json({ seasonalOn: seasonalOn(req.user.id), seasonal: seasonalFor(req.user.id) });
  });

  // ---- the gift calendar (step 16) ---------------------------------------
  // Holidays from research/holidays.json, personal dates from the Dates entries of saved cards (and the shopper's own),
  // and a marker for every chat's chosen gift. None of it is sent to the model. The minor holidays (step 21, "minor":
  // true) only show on the calendar's grid: no theme, banner, home reminder or Coming up line comes from them.
  const holidays = research.holidays ?? [];
  const seasonalOn = userId => Boolean(db.prepare("SELECT seasonal_theme FROM users WHERE id = ?").get(userId)?.seasonal_theme ?? 1);
  /** "Jordan's birthday"; an entry of another kind, or one of the shopper's own, by its own words ("Our anniversary"). */
  function dateLabel(row) {
    const words = String(row.value).split(/,| around | on | in (?=[a-z]+ \d)/i)[0].trim() || "A date";
    if (row.name && ["birthday", "anniversary", "wedding", "graduation"].includes(row.date_kind)) return `${row.name}'s ${row.date_kind}`;
    return row.name ? `${row.name}: ${words}` : words;
  }
  function personalDates(userId) {
    return db.prepare(`SELECT e.id, e.value, e.date_kind, e.date_month, e.date_day, e.recipient_id, r.name FROM card_entries e
      LEFT JOIN recipients r ON r.id = e.recipient_id
      WHERE e.user_id = ? AND e.section = 'dates' AND e.status = 'active' AND e.date_month IS NOT NULL AND e.date_day IS NOT NULL
        AND (e.recipient_id IS NULL OR r.has_card = 1) ORDER BY e.id`).all(userId)
      .map(row => ({ entryId: row.id, recipientId: row.recipient_id ?? null, name: row.name ?? null, kind: row.date_kind || "other", month: row.date_month, day: row.date_day,
        value: row.value, label: dateLabel(row), theme: kindTheme(row.date_kind) ?? "everyday", occasion: kindOccasion(row.date_kind) }));
  }
  /** The theme the season gives today, or null. For someone's date, says when a gift for it was already chosen. */
  function seasonalFor(userId) {
    if (!seasonalOn(userId)) return null;
    const pick = seasonalPick({ today: today(), holidays, personal: personalDates(userId) });
    if (pick?.kind === "personal" && pick.recipientId != null) {
      const chosen = db.prepare("SELECT chosen_at FROM gifts WHERE user_id = ? AND recipient_id = ? AND lower(occasion) = lower(?) AND chosen_at >= ? ORDER BY chosen_at DESC LIMIT 1")
        .get(userId, pick.recipientId, pick.occasion, addDays(pick.date, -60));
      if (chosen) pick.giftChosenAt = chosen.chosen_at;
    }
    return pick;
  }
  /** A chat's latest saved greeting card (as on the preference card page), or null. */
  const savedCardOf = sessionId => {
    const g = db.prepare("SELECT * FROM greeting_messages WHERE session_id = ? AND saved = 1 ORDER BY id DESC LIMIT 1").get(sessionId);
    return g ? { id: g.id, sessionId, occasion: g.occasion, card: g.card_key || cardKeyFor(g.occasion, g.style), frame: g.frame ?? null, sticker: g.sticker ?? null, text: g.body, from: g.sign_off, date: g.created_at } : null;
  };
  /**
   * The gifts chosen between two days (UTC; the page places each on its own local day): one marker per chat, with its
   * items and total, and the chat's saved card. Gifts that came with a demo card (no chat) make one marker per day.
   */
  function giftMarkers(userId, fromIso, toIso) {
    const rows = db.prepare(`SELECT g.*, r.name AS recipient_name, r.has_card, s.brief_json FROM gifts g
      LEFT JOIN recipients r ON r.id = g.recipient_id LEFT JOIN gift_sessions s ON s.id = g.session_id
      WHERE g.user_id = ? AND g.chosen_at >= ? AND g.chosen_at < ? ORDER BY g.chosen_at, g.id`).all(userId, fromIso, addDays(toIso, 1));
    const markers = new Map();
    for (const row of rows) {
      const key = row.session_id != null ? `s${row.session_id}` : `r${row.recipient_id}:${row.chosen_at.slice(0, 10)}`;
      if (!markers.has(key)) {
        const answers = parse(row.brief_json, {});
        markers.set(key, { key, sessionId: row.session_id ?? null, recipientId: row.recipient_id ?? null, hasCard: Boolean(row.has_card),
          name: row.recipient_name ?? answers.recipient_name ?? (answers.relationship ? `your ${String(answers.relationship).toLowerCase()}` : "someone"),
          occasion: row.occasion ?? null, chosenAt: row.chosen_at, items: [], card: row.session_id != null ? savedCardOf(row.session_id) : null });
      }
      const p = row.image && row.price != null ? null : snapshot.product(row.item_id);
      markers.get(key).items.push({ itemId: row.item_id, title: p?.title ?? row.title, price: row.price ?? p?.price ?? null, image: row.image ?? p?.image ?? null, url: p?.url ?? row.url });
    }
    return [...markers.values()].map(m => ({ ...m, total: Math.round(m.items.reduce((sum, i) => sum + (Number(i.price) || 0), 0) * 100) / 100 }));
  }
  app.get("/api/calendar", requireUser, (req, res) => {
    const iso = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? "")) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
    const now = today();
    const from = iso(req.query.from) ? req.query.from : `${now.slice(0, 7)}-01`;
    const to = iso(req.query.to) && req.query.to >= from && daysFrom(from, req.query.to) <= 62 ? req.query.to : addDays(from, 41);
    const personal = personalDates(req.user.id), horizon = addDays(now, 60);
    const comingUp = [
      ...holidaysBetween(majorHolidays(holidays), now, horizon).map(h => ({ type: "holiday", label: h.name, date: h.date, theme: h.theme, occasion: h.occasion })),
      ...personal.map(p => ({ type: "personal", ...p, date: nextOccurrence(p.month, p.day, now) })).filter(p => p.date <= horizon)
    ].map(c => ({ ...c, days: daysFrom(now, c.date) })).sort((a, b) => a.days - b.days || (a.type === "personal" ? -1 : 1) - (b.type === "personal" ? -1 : 1)).slice(0, 5);
    res.json({
      today: now, from, to, seasonalOn: seasonalOn(req.user.id), seasonal: seasonalFor(req.user.id),
      holidays: holidaysBetween(holidays, from, to),
      dates: personal.flatMap(p => occurrencesBetween(p.month, p.day, from, to).map(date => ({ ...p, date }))),
      gifts: giftMarkers(req.user.id, addDays(from, -1), addDays(to, 1)),
      comingUp,
      people: db.prepare("SELECT id, name FROM recipients WHERE user_id = ? AND has_card = 1 ORDER BY name").all(req.user.id).map(r => ({ id: r.id, name: r.name })),
      hasOwn: personal.length > 0 || Boolean(db.prepare("SELECT 1 FROM gifts WHERE user_id = ? LIMIT 1").get(req.user.id))
    });
  });
  // Add a date from the calendar: on a saved card's Dates, or the shopper's own (no one chosen). Removing it is the
  // ordinary entry removal (PATCH /api/entries/:id).
  app.post("/api/calendar/dates", requireUser, (req, res) => {
    const kind = DATE_KINDS.includes(req.body?.kind) ? req.body.kind : null;
    const month = Number(req.body?.month), day = Number(req.body?.day);
    const label = String(req.body?.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || (kind ? kind[0].toUpperCase() + kind.slice(1) : "");
    const valid = kind && Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(day) && day >= 1 && day <= new Date(Date.UTC(2024, month, 0)).getUTCDate();
    if (!valid || !label) return res.status(400).json({ code: "INVALID_DATE", message: "Give the date a name, a kind, a month and a day." });
    let recipientId = null;
    if (req.body?.recipientId != null && req.body.recipientId !== "") {
      const row = db.prepare("SELECT id FROM recipients WHERE id = ? AND user_id = ? AND has_card = 1").get(Number(req.body.recipientId), req.user.id);
      if (!row) return res.status(404).json({ code: "NOT_FOUND", message: "I'm sorry, I couldn't find that card any more. Please open it again from your gifts." });
      recipientId = row.id;
    }
    const entry = addDateEntry(db, { userId: req.user.id, recipientId, label, kind, month, day });
    res.status(201).json({ entry });
  });
  app.get("/api/questionnaire", (_req, res) => res.json(questionnaire));
  // Every question as the page draws it; used by the "fill in a form" sheet.
  app.get("/api/fields", (_req, res) => res.json({ fields: allFieldSpecs(questionnaire) }));
  // The Walmart-style home page: live products for its promo tiles and shelves. Public, and cached for an hour.
  const DEMO_URL = "https://gift-concierge-81506108729.us-west1.run.app";
  const HOME_TILES = [
    // Step 41: the first tile is the way in for someone looking at another screen: a QR code of the online demo's address
    // (web/assets/home/qr-demo.svg, made once for DEMO_URL; make it again if the address changes). HOME_QR=0 puts the
    // product tile back in its place (the static showcase is built that way: it has no online address to scan).
    process.env.HOME_QR === "0" ? { kicker: "New this season", title: "Winter jackets", cta: "Shop now", query: "womens winter jacket" }
      : { kicker: "Try it on your phone", title: "Scan to open WalCART", cta: DEMO_URL.replace(/^https:\/\//, ""), qr: "/assets/home/qr-demo.svg", link: DEMO_URL },
    { kicker: "Members save more", title: "Get Walmart+", cta: "Join now", promo: true },
    { kicker: "The merriest house", title: "Outdoor holiday decor", cta: "Shop now", query: "outdoor christmas decorations" },
    { kicker: "Holidays handled", title: "Baking essentials", cta: "Shop now", query: "holiday baking set" }
  ];
  const HOME_SHELVES = [
    { title: "Gifts under $25", note: "Small gifts that always land well.", query: "gift set", maxPrice: 25 },
    { title: "Toys kids are asking for", note: "Best sellers this season.", query: "toys for kids", maxPrice: 50 },
    { title: "Cozy picks for the season", note: "Warm things for cold days.", query: "throw blanket", maxPrice: 40 }
  ];
  let home = null;
  app.get("/api/home", async (_req, res) => {
    if (home && Date.now() - home.at < 3600_000) return res.json(home.body);
    const find = async (query, options = {}) => {
      if (!walmart.configured) return [];
      try {
        // No more than two items from one brand, so a shelf is not a wall of the same thing.
        const perBrand = new Map();
        return (await walmart.search({ query, sort: "bestseller", limit: 25, ...options })).products.filter(p => {
          if (!p.image || isBannedProduct(p)) return false;
          const brand = (p.brand ?? p.name.split(" ")[0]).toLowerCase(), count = (perBrand.get(brand) ?? 0) + 1;
          perBrand.set(brand, count);
          return count <= 2;
        });
      } catch { return []; }
    };
    const card = p => ({ id: p.id, name: p.name, price: p.price, wasPrice: p.wasPrice, rating: p.rating, reviews: p.reviews, image: p.thumbnail || p.image, url: p.url, flags: p.flags });
    const tiles = await Promise.all(HOME_TILES.map(async t => t.qr ? { kicker: t.kicker, title: t.title, cta: t.cta, promo: false, qr: t.qr, url: t.link, image: null } : ({ kicker: t.kicker, title: t.title, cta: t.cta, promo: Boolean(t.promo),
      url: t.query ? `https://www.walmart.com/search?q=${encodeURIComponent(t.query)}` : "https://www.walmart.com/plus",
      image: t.query ? (await find(t.query))[0]?.image ?? null : null })));
    const shelves = (await Promise.all(HOME_SHELVES.map(async s => ({ title: s.title, note: s.note,
      url: `https://www.walmart.com/search?q=${encodeURIComponent(s.query)}`, products: (await find(s.query, { maxPrice: s.maxPrice })).slice(0, 12).map(card) }))))
      .filter(s => s.products.length >= 4);
    const body = { tiles, shelves };
    if (shelves.length) home = { at: Date.now(), body };
    res.json(body);
  });

  // The team's demo stories: a shopper, what they say, and the brief behind it.
  app.get("/api/stories", (_req, res) => res.json({ stories: research.stories.map(s => ({ id: s.id, shopper: s.shopper, label: s.label, says: s.says,
    occasion: s.answers.occasion, budget: s.answers.budget, day: s.day,
    // How the story ends: shown on the page only (the name and address never go to the model).
    demo: s.demo ? { recipientName: s.demo.recipient_name, choose: s.demo.choose, cardStyle: s.demo.card_style, card: s.demo.card } : null })) }));
  // The recipient card designs, read from their list each time so new ones show up without a restart.
  // `picture` says whether the artwork is there yet; without it the page draws a plain card.
  const cardsDir = path.join(settings.webDir, "assets", "cards");
  function cardStyles() {
    let styles = [];
    try { styles = parse(fs.readFileSync(path.join(cardsDir, "recipient-styles.json"), "utf8"), {}).styles ?? []; } catch { /* no list yet */ }
    styles = styles.filter(s => /^[a-z0-9-]+$/.test(s?.key ?? ""));
    if (!styles.some(s => s.key === "metal")) styles.unshift({ key: "metal", label: "Metal", group: "Classic", ink: "light" });
    return styles.map(s => ({ key: s.key, label: String(s.label ?? s.key), group: String(s.group ?? ""), ink: s.ink === "dark" ? "dark" : "light",
      picture: fs.existsSync(path.join(cardsDir, `recipient-${s.key}.jpg`)) }));
  }
  // A story's questionnaire as the page acts it out, and whether a prepared run is waiting for it.
  const storyToday = story => new Date(`${story.day}T12:00:00`);
  app.get("/api/stories/:id/script", requireUser, (req, res) => {
    const story = research.stories.find(s => s.id === req.params.id);
    if (!story) return res.status(404).json({ code: "STORY_NOT_FOUND" });
    res.json({ ...storyScript(questionnaire, story, { userName: req.user.name, today: storyToday(story) }), prepared: Boolean(storyRuns()?.[story.id]) });
  });
  // The greeting card pictures, read from their list each time; `picture` says whether the file is there yet.
  function greetingCards() {
    let cards = [];
    try { cards = parse(fs.readFileSync(path.join(cardsDir, "greeting-cards.json"), "utf8"), {}).cards ?? []; } catch { /* no list yet */ }
    return cards.filter(c => /^[a-z0-9-]+$/.test(c?.key ?? "") && /^[a-z0-9-]+\.jpg$/.test(c?.file ?? "")).map(c => ({ key: c.key, label: String(c.label ?? c.key),
      kind: c.kind === "general" ? "general" : "occasion", occasion: c.occasion ?? null, group: c.group ?? null, file: c.file,
      // Where the words may start on this card (step 24): its picture ends above; 0.64 when the list gives none.
      textTop: Number.isFinite(Number(c.textTop)) && Number(c.textTop) > 0.5 && Number(c.textTop) < 0.8 ? Number(c.textTop) : 0.64,
      picture: fs.existsSync(path.join(cardsDir, c.file)) }));
  }
  /**
   * The card borders (steps 28 and 29), read from frames.json each time like the cards. Kept only when the key is plain,
   * and the kind is "drawn" with a known style or "image" with a frame-<name>.png|webp file that is there. An image
   * border passes on its thumb (frame-<name>-thumb.png|webp, when there) and its opening (a thick frame: the card goes
   * inside it); one whose opening is present but not four sensible fractions is dropped, as it would cover the words.
   */
  const FRAME_STYLES = new Set(["line", "double", "gold", "corners"]);
  const listFile = (name, pattern) => typeof name === "string" && pattern.test(name) && fs.existsSync(path.join(cardsDir, name));
  const validOpening = o => Array.isArray(o) && o.length === 4 && o.every(n => typeof n === "number" && Number.isFinite(n))
    && o[0] >= 0 && o[0] < o[2] && o[2] <= 1 && o[1] >= 0 && o[1] < o[3] && o[3] <= 1 && o[2] - o[0] >= 0.5 && o[3] - o[1] >= 0.5;
  function cardFrames() {
    let frames = [];
    try { frames = parse(fs.readFileSync(path.join(cardsDir, "frames.json"), "utf8"), {}).frames ?? []; } catch { /* no list yet */ }
    if (!Array.isArray(frames)) return [];
    return frames.filter(f => /^[a-z0-9-]+$/.test(f?.key ?? "") && (
      (f.kind === "drawn" && FRAME_STYLES.has(f.style)) ||
      (f.kind === "image" && listFile(f.file, /^frame-[a-z0-9-]+\.(png|webp)$/) && (f.opening === undefined || validOpening(f.opening)))))
      .map(f => ({ key: f.key, label: String(f.label ?? f.key), kind: f.kind, ...(f.kind === "drawn" ? { style: f.style } : {
        file: f.file, ...(listFile(f.thumb, /^frame-[a-z0-9-]+-thumb\.(png|webp)$/) ? { thumb: f.thumb } : {}), ...(f.opening !== undefined ? { opening: f.opening } : {}) }) }));
  }
  /**
   * The sticker sets (step 29), read from stickers.json each time. Kept when the key is plain and the file is a
   * sticker-<name>.png|webp that is there; thumb as for borders; fromWidth (how wide the From line may be beside the
   * bottom-right stickers) is a number from 0.2 to 0.84, else 0.5.
   */
  function cardStickers() {
    let sets = [];
    try { sets = parse(fs.readFileSync(path.join(cardsDir, "stickers.json"), "utf8"), {}).stickers ?? []; } catch { /* no list yet */ }
    if (!Array.isArray(sets)) return [];
    return sets.filter(s => /^[a-z0-9-]+$/.test(s?.key ?? "") && listFile(s.file, /^sticker-[a-z0-9-]+\.(png|webp)$/))
      .map(s => ({ key: s.key, label: String(s.label ?? s.key), file: s.file,
        ...(listFile(s.thumb, /^sticker-[a-z0-9-]+-thumb\.(png|webp)$/) ? { thumb: s.thumb } : {}),
        fromWidth: typeof s.fromWidth === "number" && s.fromWidth >= 0.2 && s.fromWidth <= 0.84 ? s.fromWidth : 0.5 }));
  }
  // Which occasion backgrounds exist, so new artwork shows up without a code change.
  app.get("/api/themes", (_req, res) => {
    const backgrounds = {};
    try {
      for (const file of fs.readdirSync(path.join(settings.webDir, "assets", "themes"))) {
        const match = /^([a-z-]+)-(warm|minimal)\.jpg$/.exec(file);
        if (match) (backgrounds[match[1]] ??= []).push(match[2]);
      }
    } catch { /* no artwork folder yet */ }
    res.json({ backgrounds, cardStyles: cardStyles(), greetingCards: greetingCards(), frames: cardFrames(), stickers: cardStickers() });
  });

  // ---- live progress -----------------------------------------------------
  const runs = new Map();
  function runState(sessionId) {
    if (!runs.has(sessionId)) runs.set(sessionId, { events: [], listeners: new Set(), active: false });
    return runs.get(sessionId);
  }
  function emitTo(sessionId, event) {
    const state = runState(sessionId);
    const stamped = { ...event, seq: state.events.length };
    state.events.push(stamped);
    for (const listener of state.listeners) listener(stamped);
  }

  // ---- helpers -----------------------------------------------------------
  function loadSession(id, userId) {
    const row = db.prepare("SELECT * FROM gift_sessions WHERE id = ? AND user_id = ?").get(Number(id), userId);
    if (!row) return null;
    return { id: row.id, userId: row.user_id, recipientId: row.recipient_id, answers: parse(row.brief_json, {}),
      useCard: Boolean(row.use_card), freshMode: Boolean(row.fresh_mode), status: row.status, source: row.source,
      usage: parse(row.usage_json), createdAt: row.created_at };
  }
  /**
   * Whether a chat holds something of the shopper's own, so replaying it should ask first: a message they sent, a gift
   * they chose, a card they saved. In a story chat what the story did itself does not count: its own choice, and its card
   * (the prepared words, the story's picture and From line).
   */
  function ownContent(sessionId) {
    if (db.prepare("SELECT 1 FROM messages WHERE session_id = ? AND role = 'user' AND phase = 'main' AND display_text IS NOT NULL LIMIT 1").get(sessionId)) return true;
    const gifts = db.prepare("SELECT item_id FROM gifts WHERE session_id = ? ORDER BY id").all(sessionId).map(g => String(g.item_id));
    const greeting = latestGreeting(sessionId);
    if (!gifts.length && !greeting) return false;
    const row = db.prepare("SELECT brief_json, recipient_id FROM gift_sessions WHERE id = ?").get(sessionId);
    const answers = parse(row?.brief_json, {}), story = research.stories.find(st => st.id === answers.story_id);
    if (!story?.demo) return true;
    const script = scriptedChoice(story, latestRecommendation(sessionId));
    if (gifts.length && (!script || gifts.join(",") !== script.map(p => String(p.id)).join(","))) return true;
    if (!greeting) return false;
    const name = answers.recipient_name ?? "", prepared = String(answers._prepared?.greeting ?? "");
    const words = [prepared, prepared.replaceAll("{name}", name)];
    // The card the story saved; or the one choosing made before the story set its picture and From line.
    const storyCard = greeting.card === story.demo.card.picture && (greeting.from ?? "") === story.demo.card.from;
    const fromChoosing = greeting.from == null && greeting.card === cardKeyFor(greeting.occasion, greeting.style);
    return !(words.includes(greeting.text) && (storyCard || fromChoosing));
  }
  /** The gift a story chooses at its end: the top bundle, or the top single gift. */
  function scriptedChoice(story, rec) {
    if (!rec) return null;
    const bundle = rec.bundles?.[0]?.items, single = rec.topPick?.product ? [rec.topPick.product] : null;
    return (story.demo?.choose === "single" ? single ?? bundle : bundle ?? single) ?? null;
  }
  /** The story a recipient's card belongs to (recipients.demo is "story:<id>"), or null. */
  const storyOf = row => {
    const id = /^story:(.+)$/.exec(String(row?.demo ?? ""))?.[1];
    return id ? research.stories.find(s => s.id === id) ?? null : null;
  };
  /**
   * The greeting cards saved for a recipient: for each of their chats the latest saved one, newest first. A draft made
   * when the gift was chosen, or the assistant's first words, is not saved. No address is ever stored.
   */
  function savedCards(recipientId, userId) {
    return db.prepare(`SELECT g.* FROM greeting_messages g JOIN gift_sessions s ON s.id = g.session_id
      WHERE s.recipient_id = ? AND s.user_id = ? AND g.saved = 1
        AND g.id = (SELECT MAX(id) FROM greeting_messages WHERE session_id = g.session_id AND saved = 1)
      ORDER BY g.id DESC`).all(recipientId, userId)
      .map(g => ({ id: g.id, sessionId: g.session_id, occasion: g.occasion, card: g.card_key || cardKeyFor(g.occasion, g.style), frame: g.frame ?? null, sticker: g.sticker ?? null, text: g.body, from: g.sign_off, date: g.created_at }));
  }
  function recipientView(row, userId) {
    if (!row) return null;
    const last = db.prepare("SELECT id, brief_json FROM gift_sessions WHERE recipient_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(row.id, userId);
    const story = storyOf(row);
    return { id: row.id, name: row.name, relationship: row.relationship, age: currentAge(row), gender: row.gender, hasCard: Boolean(row.has_card),
      cardStyle: row.card_style || "metal", demo: Boolean(row.demo), story: story ? { id: story.id, shopper: story.shopper, label: story.label } : null,
      entries: listEntries(db, userId, row.id), cards: savedCards(row.id, userId),
      // Step 31: the card as one view (joined items, their marks, each section's line) for the card page.
      view: cardViewFor(db, userId, row.id, today()),
      gifts: giftHistory(db, userId, row.id).map(g => {
        if (g.image && g.price != null) return g;
        const p = snapshot.product(g.itemId);
        return p ? { ...g, title: p.title, price: g.price ?? p.price, image: g.image ?? p.image, url: p.url ?? g.url } : g;
      }),
      lastSessionId: last?.id ?? null, lastAnswers: parse(last?.brief_json, null) };
  }
  /** A set of picks as the page gets it: without the reserve, each product with its Trending flag for the chat's day. */
  const clientRec = (rec, answers, sessionId = null) => {
    if (!rec) return null;
    const { reserve, shown, screenChanged, ...view } = rec;
    const pins = livePins(sessionId);
    const flag = p => (p ? { ...p, trending: flagOf(p, answers, sessionId, pins) } : p);
    return { ...view, topPick: view.topPick ? { ...view.topPick, product: flag(view.topPick.product) } : view.topPick ?? null,
      alternatives: (view.alternatives ?? []).map(a => ({ ...a, product: flag(a.product) })),
      bundles: (view.bundles ?? []).map(b => ({ ...b, items: (b.items ?? []).map(flag) })) };
  };

  // ---- Trending flags (step 17) -------------------------------------------
  // A product is Trending when it maps to one of the team's trend keywords (the entry's walmart.item_ids from their product table, or its title names the
  // keyword as whole words, the keyword's plural s optional), that keyword is rising, and the observation is still current
  // for the chat's shopping day. Several keywords: the highest score. Worked out for the page only: never stored, never
  // used for ranking, never sent to the model.
  const shoppingDay = answers => (/^\d{4}-\d{2}-\d{2}$/.test(answers?.shopping_day ?? "") ? answers.shopping_day : today());
  // Step 35: eligible keywords, not only rising ones (a measured keyword of a rising category counts too).
  // A title that goes on to name an accessory for the thing is not the thing: a "Gaming Mouse Pad" is no gaming mouse.
  const NOT_THE_THING = "(?![\\s-]+(?:pads?|mats?|stands?|holders?|cases?|covers?|chargers?|charging|docks?|skins?|grips?|bungees?|wrist rests?)(?![a-z]))";
  const risingTrends = trendTable.filter(isEligibleTrend).map(t => {
    const term = String(t.topic).toLowerCase().trim(), base = /[^s]s$/.test(term) ? term.slice(0, -1) : term;
    // Step 34: the keyword's words in order, with at most two other words between each ("Crossbody Sling Bag" answers to
    // "crossbody bag"; "Backpacks Charm" does not answer to "bag charm"). Any order was tried and flags wrong products.
    const parts = base.split(/\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const words = parts.join("(?:[\\s-]+[^\\s-]+){0,2}?[\\s-]+");
    return { entry: t, ids: new Set((t.walmart?.item_ids ?? []).map(String)), title: new RegExp(`(?<![a-z0-9])${words}s?(?![a-z0-9])${NOT_THE_THING}`, "i") };
  });
  function trendingOf(product, day) {
    if (!product) return null;
    let best = null;
    for (const t of risingTrends) {
      if (!trendIsCurrent(t.entry, day)) continue;
      if (!t.ids.has(String(product.id)) && !t.title.test(String(product.name ?? ""))) continue;
      // A keyword rising itself before one counted by its category; then the higher score.
      const rank = e => [e.direction === "rising" ? 1 : 0, e.score ?? 0];
      if (!best || rank(t.entry)[0] > rank(best)[0] || (rank(t.entry)[0] === rank(best)[0] && rank(t.entry)[1] > rank(best)[1])) best = t.entry;
    }
    return best ? trendFlagOf(best) : null;
  }
  /**
   * Step 33: a story whose prepared run was built from our picks (curated) carries its Trending flags in the run, checked
   * against both sources when it was built. In that story's chat a product of the run answers with its pinned flag, or
   * none: no date check, no title match. A product the chat found later (a live follow-up) and every other chat: as before.
   */
  // Step 43: a flag whose keyword the team sampled on TikTok or Instagram carries those samples too (shown beside its
  // own sentence). They never make a flag by themselves and never touch the ranking.
  const socialSamples = research.social instanceof Map ? research.social : new Map();
  const withSocial = flag => {
    const samples = flag ? socialSamples.get(String(flag.topic ?? "").toLowerCase()) : null;
    return samples?.length ? { ...flag, social: samples } : flag;
  };
  const flagOf = (product, answers, sessionId = null, pins = null) => withSocial(plainFlagOf(product, answers, sessionId, pins));
  function plainFlagOf(product, answers, sessionId = null, pins = null) {
    if (!product) return null;
    const run = answers?.story_id ? storyRuns()?.[answers.story_id] : null;
    if (run?.curated) {
      const entry = (run.products ?? []).find(e => String(e.product?.id) === String(product.id));
      if (entry) return entry.trending ?? null;
    }
    // Step 34 (L-5): in a live chat, a product this chat's rising-keyword search returned carries that keyword and its
    // place in Walmart's best-seller order (the sentence then has the Walmart half). It wins over today's rule.
    const pin = (pins ?? livePins(sessionId)).get(String(product.id));
    // Step 39: a pin that rests on Walmart's order alone gives way to a keyword the title answers to.
    if (pin && pin.own !== "walmart") return pin;
    return trendingOf(product, shoppingDay(answers)) ?? pin ?? null;
  }
  /** The pinned flags of a chat's trend searches, by item id. */
  function livePins(sessionId) {
    if (sessionId == null) return new Map();
    return new Map(db.prepare("SELECT * FROM session_trends WHERE session_id = ?").all(sessionId)
      .map(r => [String(r.item_id), r.basis === "walmart"
        // Step 39: among Walmart's best sellers for the search that found it; no Google keyword behind it.
        ? { topic: r.topic, growthPct: null, windowEnd: null, own: "walmart", walmartRank: r.position, checkedOn: r.checked_on ?? null }
        : r.category_scope
        // Step 35: a pin from a category keyword says what was measured, with no percentage.
        ? { topic: r.topic, growthPct: null, windowEnd: r.window_end ?? null, category: { scope: r.category_scope, rising: r.category_rising, measured: r.category_measured }, own: "stable", walmartRank: r.position, checkedOn: r.checked_on ?? null }
        : { topic: r.topic, growthPct: r.growth_pct ?? null, windowEnd: r.window_end ?? null, walmartRank: r.position, checkedOn: r.checked_on ?? null }]));
  }
  const latestRecommendation = sessionId => {
    const row = db.prepare("SELECT version, payload_json, change_note FROM recommendations WHERE session_id = ? ORDER BY version DESC LIMIT 1").get(sessionId);
    return row ? { version: row.version, changeNote: row.change_note, ...parse(row.payload_json, {}) } : null;
  };
  const latestGreeting = sessionId => {
    const row = db.prepare("SELECT * FROM greeting_messages WHERE session_id = ? ORDER BY id DESC LIMIT 1").get(sessionId);
    // Messages saved before cards had keys get the occasion's card in the style they were saved with.
    if (!row) return null;
    // Sent (step 19): the card was sent and is unchanged since (sentAt), or it was sent and then changed (sentBefore).
    const sent = db.prepare("SELECT * FROM greeting_messages WHERE session_id = ? AND sent_at IS NOT NULL ORDER BY id DESC LIMIT 1").get(sessionId);
    const same = sent && (sent.id === row.id || (sent.body === row.body && (sent.card_key ?? "") === (row.card_key ?? "") && (sent.frame ?? "") === (row.frame ?? "") && (sent.sticker ?? "") === (row.sticker ?? "") && (sent.sign_off ?? "") === (row.sign_off ?? "")));
    // Messages saved before cards had keys get the occasion's card in the style they were saved with.
    return { id: row.id, occasion: row.occasion, art: artKey(row.occasion), style: row.style, text: row.body, itemId: row.item_id,
      card: row.card_key || cardKeyFor(row.occasion, row.style), frame: row.frame ?? null, sticker: row.sticker ?? null, from: row.sign_off, sentAt: same ? sent.sent_at : null, sentBefore: Boolean(sent) && !same };
  };
  function sessionView(session) {
    const recipient = session.recipientId ? db.prepare("SELECT * FROM recipients WHERE id = ?").get(session.recipientId) : null;
    // The conversation as the shopper sees it: their words, ours, the questions with their controls, and each set of results.
    const thread = db.prepare("SELECT id, role, display_text, ui_json FROM messages WHERE session_id = ? AND (display_text IS NOT NULL OR ui_json IS NOT NULL) ORDER BY id").all(session.id)
      .map(m => ({ id: m.id, role: m.role, text: m.display_text, ui: parse(m.ui_json) }));
    const versions = db.prepare("SELECT version, change_note, created_at FROM recommendations WHERE session_id = ? ORDER BY version").all(session.id);
    const chosen = db.prepare("SELECT item_id, title, price, image FROM gifts WHERE session_id = ? ORDER BY id").all(session.id);
    const feedback = db.prepare("SELECT item_id, signal FROM item_feedback WHERE session_id = ?").all(session.id);
    const { _intake, _prepared, chat_notes, ...answers } = session.answers;
    return {
      id: session.id, status: session.status, source: session.source, answers, useCard: session.useCard, freshMode: session.freshMode,
      // Step 41: a photo sent during the questions is waiting for the first search.
      photoKept: Boolean(db.prepare("SELECT 1 FROM session_photos WHERE session_id = ?").get(session.id)),
      missing: session.status === "intake" ? missingRequired(questionnaire, answers) : [],
      timing: deliveryPlan(answers),
      recipient: recipientView(recipient, session.userId), recommendations: clientRec(latestRecommendation(session.id), session.answers, session.id), versions, thread,
      greeting: latestGreeting(session.id),
      // The gift box (step 26): what is in it, its total against the budget, whether that is what was saved, and the
      // demo checkout.
      box: boxView(session),
      choice: chosen.length ? { itemIds: chosen.map(c => c.item_id), bundle: chosen.length > 1,
        title: chosenTitle(chosen.map(c => c.title)), checkedOutAt: boxRow(session.id).checked_out_at ?? null,
        // Each chosen gift as it was saved, for the gift box's list (step 21) when the picks no longer show it.
        items: chosen.map(c => ({ itemId: c.item_id, title: c.title, price: c.price ?? null, image: c.image ?? null })) } : null,
      feedback, usage: session.usage, running: runState(session.id).active, createdAt: session.createdAt, ownContent: ownContent(session.id)
    };
  }

  /** The nearest store is looked up here from the ZIP and shown beside the results; the model never gets either. */
  async function findStore(ctx) {
    try {
      const zip = ctx.session.answers.delivery_zip;
      if (zip && walmart.configured && walmart.stores) ctx.store = (await walmart.stores(zip)).stores[0] ?? null;
    } catch { ctx.store = null; }
  }

  /** After a Refresh the page shows something the agent did not present; tell it, once, at the start of its next turn. */
  function withScreenState(sessionId, content) {
    const row = db.prepare("SELECT version, payload_json FROM recommendations WHERE session_id = ? ORDER BY version DESC LIMIT 1").get(sessionId);
    const rec = parse(row?.payload_json, null);
    if (!rec?.screenChanged) return content;
    delete rec.screenChanged;
    db.prepare("UPDATE recommendations SET payload_json = ? WHERE session_id = ? AND version = ?").run(json(rec), sessionId, row.version);
    const note = screenNote(rec);
    return Array.isArray(content) ? [{ type: "text", text: note }, ...content] : `${note}\n\n${content}`;
  }

  // ---- the public demo's daily caps (step 12) -----------------------------------
  const utcDay = () => new Date().toISOString().slice(0, 10);
  const claudeSpentToday = () => db.prepare("SELECT usd FROM site_spend WHERE day = ?").get(utcDay())?.usd ?? 0;
  /** The Claude client, unless the public demo has spent today's allowance (then the rules answer, and the chat says so). */
  const liveClient = () => (publicMode && client && claudeSpentToday() >= caps.claudeUsdPerDay ? null : client);
  const messagesToday = userId => db.prepare("SELECT COUNT(*) AS n FROM message_log WHERE user_id = ? AND day = ?").get(userId, utcDay()).n;
  /** A message to a live chat counts against the account's daily allowance; true when it may go ahead. */
  function takeMessage(req, res) {
    if (!publicMode) return true;
    if (messagesToday(req.user.id) >= caps.messagesPerAccountPerDay) {
      res.status(429).json({ code: "DAILY_LIMIT", message: "I'm sorry, you've reached today's message limit for this demo. Please come back tomorrow and we'll carry on." });
      return false;
    }
    db.prepare("INSERT INTO message_log (user_id, day) VALUES (?, ?)").run(req.user.id, utcDay());
    return true;
  }
  const BUDGET_NOTE = "I'm sorry, the assistant has reached today's limit for this demo, so these picks come from our simpler search. Please try again tomorrow for a fuller one.";

  /** Run the agent (or the fallback) for one turn and stream progress to the page. */
  async function executeRun(session, { kind, userContent, displayText, surprise = false }) {
    const state = runState(session.id);
    state.active = true; state.events = [];
    const started = Date.now();
    // Numbers only (step 22): how long each part of the run took. Kept with the chat's usage.
    const timing = { kind, at: new Date().toISOString(), preSearchMs: null, turns: [], firstPartialMs: null, totalMs: null };
    const emit = event => emitTo(session.id, event);
    const ctx = createRunContext({ db, walmart, momentum, trendTable, categorySignals, session, emit, limits: settings.limits });
    // Picks checked while the model is still writing them go to the page at once, top pick first (step 22).
    const onPartial = partial => {
      timing.firstPartialMs ??= Date.now() - started;
      const type = session.answers.gift_type;
      emit({ type: "partial", recommendations: clientRec({ ...partial, delivery: deliveryNote(ctx.plan(), ctx.store), source: "agent", version: null,
        open: type === "Individual gift" ? "single" : type === "Curated bundle" ? "bundle" : null }, session.answers, session.id) });
    };
    let result = null, note = null, noteUi = null, agentRan = false, rescuedSet = false;
    emit({ type: "start" });
    await findStore(ctx);
    try {
      // "Surprise me" (step 25) goes straight to the safety net; the agent is not asked.
      if (surprise) throw new AgentUnavailable("surprise");
      const agent = liveClient();
      if (!agent) throw new AgentUnavailable(client ? "daily_budget" : "no_credential");
      if (kind !== "first") userContent = withScreenState(session.id, userContent);
      // A chat's first run: the first round of searches is done by code before the model is asked (step 22).
      let preSearched = false;
      if (kind === "first") {
        const before = Date.now();
        const block = await preSearch(ctx).catch(error => { console.warn("pre-search failed:", error.message); return null; });
        userContent = withPreSearch(userContent, block);
        preSearched = Boolean(block);
        timing.preSearchMs = Date.now() - before;
        // Step 41: a photo sent during the questions goes with the first message, once; then it is no longer kept apart.
        const photo = db.prepare("SELECT media_type, data FROM session_photos WHERE session_id = ?").get(session.id);
        if (photo && typeof userContent === "string") {
          userContent = [{ type: "image", source: { type: "base64", media_type: photo.media_type, data: photo.data } }, { type: "text", text: `${userContent}\n\n${PHOTO_NOTE}` }];
          db.prepare("DELETE FROM session_photos WHERE session_id = ?").run(session.id);
        }
      }
      agentRan = true;
      result = await runAgent({ ctx, client: agent, model: settings.model, effort: kind === "first" ? settings.firstEffort ?? settings.effort : settings.effort, userContent, displayText,
        stopAfterPresent: kind === "first", timeoutMs: (kind === "first" ? settings.limits.runSeconds : 60) * 1000,
        stream: kind === "first", onPartial: kind === "first" ? onPartial : null, timing, preSearched });
      if (kind === "first" && !result.presented) throw new AgentUnavailable("no_result");
      if (kind === "first") db.prepare("UPDATE gift_sessions SET source = 'agent' WHERE id = ?").run(session.id);
    } catch (error) {
      const reason = error instanceof AgentUnavailable ? error.reason : "error";
      if (!(error instanceof AgentUnavailable)) console.error("run failed:", error);
      else if (!["no_credential", "surprise"].includes(reason)) console.warn(`agent unavailable (${error.message})`);
      // When the agent never ran the turn was never stored; keep it so the conversation is complete (and the shopper's
      // tap or words show in the chat).
      if (!agentRan) db.prepare("INSERT INTO messages (session_id, role, content_json, display_text) VALUES (?, 'user', ?, ?)").run(session.id, json(userContent), displayText);
      if (kind === "first" || !latestRecommendation(session.id)) {
        emit({ type: "fallback", reason });
        try {
          // Picks already on the page stay; the rules fill the rest (step 22).
          let presented = ctx.result.presented ?? (surprise ? null : await rulesSelection(ctx, { keep: ctx.partials?.count ? ctx.partials.payload : null }));
          let rescued = null;
          if (!presented) {
            // Step 25: nothing found. Widen and say so; or say where it got stuck, with ways on; or the safety net.
            rescued = await rescueSelection(ctx, { questionnaire, research, trends: trendTable, day: shoppingDay(session.answers), surprise });
            presented = rescued.presented;
            note = rescued.note; noteUi = rescued.ui; rescuedSet = Boolean(presented);
          }
          if (presented) { result = { ...ctx.result, presented }; db.prepare("UPDATE gift_sessions SET source = COALESCE(source, 'rules') WHERE id = ?").run(session.id); }
          if (presented && !rescued && reason === "daily_budget") note = BUDGET_NOTE;
        } catch (inner) {
          console.error("fallback failed:", inner);
          note = RESCUE_LINES.walmart; noteUi = { kind: "stuck", reason: "walmart", buttons: [{ label: "Try again", action: "retry" }] };
        }
      } else {
        note = reason === "daily_budget" ? "I'm sorry, the assistant has reached today's limit for this demo, so I can't make that change today. Your picks are just as they were, and you can try again tomorrow."
          : reason === "no_credential"
          ? "I'm sorry, the assistant is offline right now, so I can't make that change. Your picks are just as they were, and connecting a Claude API key brings the chat back."
          : "I'm sorry, I couldn't finish that just now. Your picks are just as they were, so please try once more.";
        result = { ...ctx.result };
      }
      // A widened set's line (step 25) introduces the set, so it goes above it: the set's marker moves below the line.
      const marker = note && rescuedSet ? db.prepare("SELECT id, ui_json FROM messages WHERE session_id = ? AND phase = 'ui' AND ui_json LIKE '%\"kind\":\"results\"%' ORDER BY id DESC LIMIT 1").get(session.id) : null;
      if (marker) db.prepare("DELETE FROM messages WHERE id = ?").run(marker.id);
      if (note) db.prepare("INSERT INTO messages (session_id, role, content_json, display_text, ui_json) VALUES (?, 'assistant', ?, ?, ?)")
        .run(session.id, json([{ type: "text", text: note }]), note, noteUi ? json(noteUi) : null);
      if (marker) db.prepare("INSERT INTO messages (session_id, role, content_json, phase, ui_json) VALUES (?, 'assistant', '\"\"', 'ui', ?)").run(session.id, marker.ui_json);
    }
    // An empty search never leaves the chat in "error" (step 25): the shopper can tap a way on, or just type.
    db.prepare("UPDATE gift_sessions SET status = 'ready', updated_at = datetime('now') WHERE id = ?").run(session.id);
    state.active = false;
    timing.totalMs = Date.now() - started;
    if (client) recordTiming(db, session.id, timing);
    emit({ type: "done", reply: note ?? result?.reply ?? null, changed: { recommendations: Boolean(result?.presented), brief: Boolean(result?.briefChanged),
      card: (result?.cardChanges ?? []).length > 0, message: Boolean(result?.message) } });
    // The reserve's reasons, written after the picks are on the page; nothing waits for it and a failure changes nothing.
    const presentedVersion = result?.presented?.version;
    if (liveClient() && kind === "first" && presentedVersion && result.presented.source === "agent") {
      reasonsPending.add(session.id);
      fillReserveReasons({ db, session, version: presentedVersion, client: liveClient(), model: settings.model })
        .catch(error => console.warn("reserve reasons skipped:", error.message))
        .finally(() => reasonsPending.delete(session.id));
    }
  }
  const reasonsPending = new Set();  // chats whose reserve reasons are being written (tests wait on it)
  const startRun = (session, options) => { executeRun(session, options).catch(error => { console.error(error); runState(session.id).active = false; emitTo(session.id, { type: "done", reply: "I'm sorry, something went wrong on our side. Please try again." }); }); };

  // ---- recipients and cards ----------------------------------------------
  app.get("/api/recipients", requireUser, (req, res) => {
    // The shopper's own cards by when they last changed, then the stories' cards in the stories' fixed order.
    const rows = db.prepare("SELECT * FROM recipients WHERE user_id = ? AND has_card = 1 ORDER BY updated_at DESC, id DESC").all(req.user.id);
    const place = row => { const story = storyOf(row); return story ? 1 + research.stories.indexOf(story) : 0; };
    const ordered = rows.map((row, i) => ({ row, i })).sort((a, b) => place(a.row) - place(b.row) || a.i - b.i).map(x => x.row);
    res.json({ recipients: ordered.map(row => recipientView(row, req.user.id)) });
  });
  const ownRecipient = (req, res) => {
    const row = db.prepare("SELECT * FROM recipients WHERE id = ? AND user_id = ?").get(Number(req.params.id), req.user.id);
    if (!row) res.status(404).json({ code: "NOT_FOUND" });
    return row;
  };
  app.get("/api/recipients/:id", requireUser, (req, res) => { const row = ownRecipient(req, res); if (row) res.json({ recipient: recipientView(row, req.user.id) }); });
  // Change the card's design. Only a style from the list is accepted.
  app.patch("/api/recipients/:id", requireUser, (req, res) => {
    const row = ownRecipient(req, res); if (!row) return;
    const key = String(req.body?.cardStyle ?? "");
    if (!cardStyles().some(s => s.key === key)) return res.status(400).json({ code: "INVALID_CARD_STYLE", message: "I'm sorry, that card style isn't available. Please pick another one." });
    db.prepare("UPDATE recipients SET card_style = ? WHERE id = ?").run(key, row.id);
    res.json({ recipient: recipientView(db.prepare("SELECT * FROM recipients WHERE id = ?").get(row.id), req.user.id) });
  });
  app.post("/api/recipients/:id/confirm", requireUser, (req, res) => {
    const row = ownRecipient(req, res); if (!row) return;
    confirmPending(db, req.user.id, row.id);
    res.json({ recipient: recipientView(db.prepare("SELECT * FROM recipients WHERE id = ?").get(row.id), req.user.id) });
  });
  /**
   * Adding by hand (step 31): an entry that repeats an item joins it and is not stored again; one that Likes and Avoid
   * would disagree about stores nothing and answers 409 CARD_CONFLICT with the entry in the way and the choices, until
   * it is sent again with resolve "pause" (the like is paused) or "remove" (the entry in the way goes).
   */
  app.post("/api/recipients/:id/entries", requireUser, (req, res) => {
    const row = ownRecipient(req, res); if (!row) return;
    const section = String(req.body?.section ?? ""), value = String(req.body?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    const resolve = req.body?.resolve === "pause" || req.body?.resolve === "remove" ? req.body.resolve : null;
    if (section === "likes" || section === "dislikes" || section === "owns") {
      const { conflict, joins } = cardConflict(cardViewFor(db, req.user.id, row.id, today()), section, value);
      if (conflict) {
        const choices = section === "dislikes" ? ["pause", "remove"] : ["remove"];
        if (!resolve || !choices.includes(resolve)) {
          return res.status(409).json({ code: "CARD_CONFLICT", conflict: { id: conflict.id, section: conflict.section, value: conflict.value, phrase: conflict.phrase }, choices,
            message: section === "dislikes" ? `Likes has "${conflict.value}".` : `Avoid has "${conflict.phrase}".` });
        }
        if (section === "dislikes") {
          for (const like of conflict.likes ?? [{ id: conflict.id }]) {
            if (resolve === "pause") setPaused(db, req.user.id, like.id, true, `You asked to avoid ${value}`);
            else removeItem(db, req.user.id, like.id);
          }
        } else {
          const view = cardViewFor(db, req.user.id, row.id, today());
          const item = view.sections.dislikes.find(i => i.id === conflict.id);
          if (item) removeAvoidPhrase(db, req.user.id, item, conflict.phrase);
        }
      } else if (joins) {
        return res.json({ joined: { id: joins.id, section, value: joins.value }, recipient: recipientView(row, req.user.id) });
      }
    }
    const result = addEntry(db, { userId: req.user.id, recipientId: row.id, section, value, source: "shopper_said" });
    if (result.error) return res.status(400).json({ code: "INVALID_ENTRY", message: result.error });
    res.json({ ...(result.duplicate ? { joined: { id: result.entry.id, section, value: result.entry.value } } : { added: { id: result.entry.id, section, value: result.entry.value } }), recipient: recipientView(row, req.user.id) });
  });
  // Edit a card by talking to the agent. The turn runs in the recipient's latest gift conversation.
  app.post("/api/recipients/:id/chat", requireUser, (req, res) => {
    const row = ownRecipient(req, res); if (!row) return;
    const textValue = String(req.body?.text ?? "").trim().slice(0, 600);
    const last = db.prepare("SELECT id FROM gift_sessions WHERE recipient_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(row.id, req.user.id);
    if (!textValue || !last) return res.status(400).json({ code: "EMPTY" });
    if (!client) return res.status(503).json({ code: "AGENT_OFFLINE", message: "I'm sorry, the assistant is offline right now. You can edit the entries by hand below." });
    const session = loadSession(last.id, req.user.id);
    if (busy(session, res)) return;
    startRun(session, { kind: "chat", displayText: `Card change: ${textValue}`,
      userContent: `[preference card page] The shopper asks for this change to the recipient's preference card:\n<shopper_notes>\n${textValue}\n</shopper_notes>\nMake it with update_preference_card (target "recipient", source "shopper_said"). Do not present recommendations. Reply with one short sentence.` });
    res.status(202).json({ sessionId: session.id });
  });
  app.delete("/api/recipients/:id", requireUser, (req, res) => {
    const row = ownRecipient(req, res); if (!row) return;
    db.prepare("DELETE FROM recipients WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });
  app.patch("/api/entries/:id", requireUser, (req, res) => {
    const id = Number(req.params.id);
    // Step 31: { paused: true, reason } / { paused: false } for a like on a recipient's card; { status, item: true } acts on
    // every entry the item joins (the card page's Keep and Remove).
    if (typeof req.body?.paused === "boolean") {
      const paused = setPaused(db, req.user.id, id, req.body.paused, String(req.body.reason ?? ""));
      if (paused.error) return res.status(400).json({ code: "NOT_A_LIKE", message: "I'm sorry, only a like on a recipient's card can be paused." });
      return res.json({ ok: true, ids: paused.ids });
    }
    const result = req.body?.value != null ? editEntry(db, req.user.id, id, req.body.value)
      : req.body?.item && req.body?.status === "removed" ? removeItem(db, req.user.id, id)
      : req.body?.item && req.body?.status === "active" ? keepItem(db, req.user.id, id)
      : setEntryStatus(db, req.user.id, id, ["active", "removed"].includes(req.body?.status) ? req.body.status : "active");
    if (result.error) return res.status(404).json({ code: "NOT_FOUND" });
    res.json({ ok: true });
  });
  app.get("/api/me/card", requireUser, (req, res) => res.json({ entries: listEntries(db, req.user.id, null) }));
  app.delete("/api/me", requireUser, async (req, res) => {
    await forgetMail(req.user.id);  // the Gmail connection is revoked at Google and deleted here (step 23)
    db.prepare("UPDATE mail_log SET user_id = NULL, session_id = NULL WHERE user_id = ?").run(req.user.id);
    db.prepare("DELETE FROM users WHERE id = ?").run(req.user.id);
    res.setHeader("set-cookie", `gc=; ${cookieFlags(req, 0)}`);
    res.json({ ok: true });
  });

  // ---- gift sessions -----------------------------------------------------
  app.get("/api/sessions", requireUser, (req, res) => {
    const rows = db.prepare(`SELECT s.id, s.status, s.brief_json, s.created_at, s.demo, r.name AS recipient_name
      FROM gift_sessions s LEFT JOIN recipients r ON r.id = s.recipient_id WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 30`).all(req.user.id);
    res.json({ sessions: rows.map(row => {
      const a = parse(row.brief_json, {});
      const story = a.story_id ? research.stories.find(st => st.id === a.story_id) : null;
      return { id: row.id, status: row.status, recipientName: row.recipient_name || a.relationship, occasion: a.occasion, budget: a.budget, createdAt: row.created_at,
        story: story ? { id: story.id, shopper: story.shopper, label: story.label } : null, demo: Boolean(row.demo), ownContent: story ? ownContent(row.id) : undefined };
    }) });
  });

  // A new gift chat. Nothing is searched yet: the chat collects the brief first.
  app.post("/api/sessions", requireUser, (req, res) => {
    // A demo story arrives complete. The page has acted out its questionnaire, so the chat keeps the same questions and answers.
    // With a prepared run the results are written at once (no Claude, no Walmart); without one the search starts live.
    if (req.body?.story) {
      const story = research.stories.find(s => s.id === req.body.story);
      if (!story) return res.status(404).json({ code: "STORY_NOT_FOUND" });
      const { answers, errors } = validateAnswers(questionnaire, story.answers, { today: storyToday(story) });
      if (Object.keys(errors).length) return res.status(500).json({ code: "STORY_INVALID", errors });
      const run = storyRuns()?.[story.id] ?? null;
      // A replay may replace the chat it was started from: only the shopper's own chat of the same story. It keeps that
      // chat's Demo mark, and the old chat goes only once the new one exists.
      const old = req.body?.replaces != null ? loadSession(req.body.replaces, req.user.id) : null;
      const replaces = old?.answers?.story_id === story.id ? old : null;
      // Played again from its card (no chat named): the story's earlier chats on that card that hold nothing of the
      // shopper's own make way too, so the card never gathers the same gift and greeting card twice.
      const card = storyCardRow(req.user.id, story.id);
      const making = replaces ? [replaces] : req.body?.replaces == null && card
        ? db.prepare("SELECT id FROM gift_sessions WHERE user_id = ? AND recipient_id = ? AND json_extract(brief_json, '$.story_id') = ? ORDER BY id")
          .all(req.user.id, card.id, story.id).filter(row => !ownContent(row.id)).map(row => loadSession(row.id, req.user.id))
        : [];
      const demo = making.map(s => db.prepare("SELECT demo FROM gift_sessions WHERE id = ?").get(s.id)?.demo ?? null).find(Boolean) ?? null;
      const created = createStorySession(req.user, story, answers, run, { demo });
      for (const s of making) replaceSession(s);
      const replaced = making[0]?.id ?? null;
      if (run) return res.status(201).json({ id: created, prepared: true, replay: run.progress ?? [], replaced });
      beginSearch(created, req.user.id);
      return res.status(201).json({ id: created, replaced });
    }
    let recipientId = null, known = {};
    if (req.body?.recipientId != null) {
      const row = db.prepare("SELECT * FROM recipients WHERE id = ? AND user_id = ?").get(Number(req.body.recipientId), req.user.id);
      if (!row) return res.status(404).json({ code: "RECIPIENT_NOT_FOUND" });
      recipientId = row.id;
      // What the last chat for them settled, or for a demo person with no chat yet, what the demo file gives.
      const last = parse(db.prepare("SELECT brief_json FROM gift_sessions WHERE recipient_id = ? AND user_id = ? AND status != 'intake' ORDER BY id DESC LIMIT 1").get(row.id, req.user.id)?.brief_json, null)
        ?? research.people?.find(p => p.id === row.demo)?.brief ?? {};
      known = { relationship: row.relationship ?? last.relationship, recipient_name: row.name, age: currentAge(row), gender: row.gender,
        interests: last.interests, custom_interest: last.custom_interest, delivery_zip: last.delivery_zip, gift_type: last.gift_type, bundle_size: last.bundle_size };
      // Step 32: from a saved card (and using it), the interests follow the card: what it pauses or avoids is left out
      // of this chat's brief, and the page says so. Stories start elsewhere and are unchanged.
      if (row.has_card && req.body?.useCard !== false) {
        const aside = setAsideInterests(cardViewFor(db, req.user.id, row.id, today()), known.interests ?? [], known.custom_interest ?? null);
        known.interests = aside.interests; known.custom_interest = aside.customInterest ?? undefined;
        if (aside.setAside.length) known._card_skipped = aside.setAside;
      }
    }
    // The shopper may arrive having picked the occasion on the way in; the page takes its theme from it.
    if (typeof req.body?.occasion === "string") known.occasion = req.body.occasion;
    const meta = { asked: [], fieldsAsked: [], returning: recipientId != null };
    const { _card_skipped: skipped, ...knownAnswers } = known;
    const answers = applyAnswers(questionnaire, { _intake: meta, ...(skipped ? { _card_skipped: skipped } : {}) }, knownAnswers).answers;
    const info = db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json, status, use_card, fresh_mode) VALUES (?, ?, ?, 'intake', ?, ?)")
      .run(req.user.id, recipientId, json(answers), req.body?.useCard === false ? 0 : 1, req.body?.freshMode ? 1 : 0);
    const session = loadSession(Number(info.lastInsertRowid), req.user.id);
    const opened = openIntake({ db, session, questionnaire, userName: req.user.name });
    if (opened.complete) beginSearch(session.id, req.user.id);
    res.status(201).json({ id: session.id });
  });

/**
   * A story's chat: the brief, and the questions and answers the page acts out. With a prepared run the results go
   * straight in (no Claude, no Walmart); without one the caller starts the live search.
   */
  function createStorySession(user, story, answers, run, { demo = null, finish = false } = {}) {
    answers.shopping_day = story.day; answers.story_id = story.id;
    if (run) answers._prepared = { recordedAt: run.recordedAt, greeting: run.greeting ?? null };
    // Every play of a story belongs to the story's one preference card (made now if there is none; it becomes a saved card
    // when the story ends).
    const recipientId = storyCardRow(user.id, story.id)?.id ?? newStoryCard(user, story, answers);
    const created = Number(db.prepare("INSERT INTO gift_sessions (user_id, recipient_id, brief_json, status, demo) VALUES (?, ?, ?, 'intake', ?)")
      .run(user.id, recipientId, json(answers), demo).lastInsertRowid);
    const script = storyScript(questionnaire, story, { userName: user.name, today: storyToday(story) });
    for (const step of script.steps) {
      saveUi(db, created, "assistant", step.text, { kind: "ask", fields: step.fields });
      saveUi(db, created, "user", step.bubble);
    }
    saveUi(db, created, "assistant", script.closing);
    if (run) openPrepared(created, user.id, run);
    // The examples an account starts with arrive as the story ends: the gift chosen and the card finished.
    if (run && finish && story.demo) {
      const session = loadSession(created, user.id), products = scriptedChoice(story, latestRecommendation(created));
      if (products) {
        recordChoice(user, session, products);
        const occasion = String(answers.occasion ?? "Just because");
        const card = greetingCards().some(c => c.key === story.demo.card.picture) ? story.demo.card.picture : cardKeyFor(occasion, "warm");
        db.prepare("INSERT INTO greeting_messages (session_id, occasion, style, body, item_id, card_key, sign_off, saved) VALUES (?, ?, ?, ?, ?, ?, ?, 1)")
          .run(created, occasion, "warm", String(run.greeting ?? "").replaceAll("{name}", answers.recipient_name ?? "") || "With love.", products[0].id, card, story.demo.card.from);
        confirmPending(db, user.id, recipientId);
      }
    }
    return created;
  }

  /**
   * Story cards made before "Already has" was filled in get its entries at sign-in: what the story says the recipient
   * has, and the gifts of the story's chats on the card. Safe to run every time: nothing is doubled, and an entry the
   * shopper removed is not put back.
   */
  function storyCardEntries(user) {
    for (const story of research.stories) {
      const card = db.prepare("SELECT id FROM recipients WHERE user_id = ? AND demo = ? AND has_card = 1").get(user.id, `story:${story.id}`);
      if (!card) continue;
      const chats = db.prepare("SELECT id FROM gift_sessions WHERE user_id = ? AND recipient_id = ? AND json_extract(brief_json, '$.story_id') = ? ORDER BY id")
        .all(user.id, card.id, story.id);
      const add = (value, source, sessionId) => addEntry(db, { userId: user.id, recipientId: card.id, section: "owns", value, source, status: "active", sessionId, keepRemoved: true });
      for (const thing of story.demo?.owns ?? []) add(thing, "questionnaire", chats.at(-1)?.id ?? null);
      for (const chat of chats) {
        for (const gift of db.prepare("SELECT title FROM gifts WHERE session_id = ? ORDER BY id").all(chat.id)) add(productShortName(gift.title), "gift", chat.id);
      }
    }
  }

  /** A story's preference card: the saved one if there is one, else one still waiting for its story to end. */
  function storyCardRow(userId, storyId) {
    return db.prepare("SELECT * FROM recipients WHERE user_id = ? AND demo = ? ORDER BY has_card DESC, id DESC LIMIT 1").get(userId, `story:${storyId}`) ?? null;
  }
  function newStoryCard(user, story, answers) {
    const style = cardStyles().some(s => s.key === story.demo?.card_style) ? story.demo.card_style : null;
    return Number(db.prepare(`INSERT INTO recipients (user_id, name, relationship, age, age_recorded_on, gender, has_card, card_style, demo)
      VALUES (?, ?, ?, ?, date('now'), ?, 0, ?, ?)`).run(user.id, answers.recipient_name || `My ${String(answers.relationship ?? "friend").toLowerCase()}`,
      answers.relationship ?? null, answers.age ?? null, answers.gender ?? null, style, `story:${story.id}`).lastInsertRowid);
  }

  /**
   * Accounts from before the stories had cards: once, at sign-in, each story's latest chat that chose a gift gives its
   * recipient to the story as a saved card (its entries kept, the story's design if it had none). A story that already
   * has a card, or whose chats chose nothing, is left alone, and a card deleted later is not brought back.
   */
  function storyCards(user) {
    if (db.prepare("SELECT story_cards FROM users WHERE id = ?").get(user.id)?.story_cards) return;
    db.prepare("UPDATE users SET story_cards = 1 WHERE id = ?").run(user.id);
    for (const story of research.stories) {
      if (storyCardRow(user.id, story.id)) continue;
      const row = db.prepare(`SELECT s.recipient_id AS id, r.demo FROM gift_sessions s JOIN recipients r ON r.id = s.recipient_id
        WHERE s.user_id = ? AND json_extract(s.brief_json, '$.story_id') = ? AND EXISTS (SELECT 1 FROM gifts g WHERE g.session_id = s.id)
        ORDER BY s.id DESC LIMIT 1`).get(user.id, story.id);
      if (!row || row.demo) continue;
      const style = cardStyles().some(s => s.key === story.demo?.card_style) ? story.demo.card_style : null;
      // Chats from before stories named their recipient called them "My partner" and the like: they take the story's name.
      db.prepare("UPDATE recipients SET demo = ?, card_style = COALESCE(card_style, ?), name = CASE WHEN name LIKE 'My %' AND ? IS NOT NULL THEN ? ELSE name END WHERE id = ?")
        .run(`story:${story.id}`, style, story.demo?.recipient_name ?? null, story.demo?.recipient_name ?? null, row.id);
      confirmPending(db, user.id, row.id);
    }
  }

  /**
   * The demo examples, once per account: the demo recipients (Alex) and, when prepared runs exist, the three stories as
   * finished chats. Deleting any of them is final, since the account is marked as seeded.
   */
  function seedDemo(user) {
    if (db.prepare("SELECT demo_seeded FROM users WHERE id = ?").get(user.id)?.demo_seeded) return;
    db.prepare("UPDATE users SET demo_seeded = 1 WHERE id = ?").run(user.id);
    for (const person of research.people ?? []) {
      if (db.prepare("SELECT 1 FROM recipients WHERE user_id = ? AND lower(name) = lower(?)").get(user.id, person.name)) continue;
      const recipientId = Number(db.prepare(`INSERT INTO recipients (user_id, name, relationship, age, age_recorded_on, gender, has_card, card_style, demo)
        VALUES (?, ?, ?, ?, date('now'), ?, 1, ?, ?)`).run(user.id, person.name, person.relationship ?? null, person.age ?? null, person.gender ?? null, person.cardStyle ?? null, person.id).lastInsertRowid);
      for (const entry of person.entries ?? []) addEntry(db, { userId: user.id, recipientId, section: entry.section, value: entry.value, source: entry.source ?? "shopper_said", status: "active" });
      for (const gift of person.gifts ?? []) {
        db.prepare("INSERT INTO gifts (user_id, recipient_id, item_id, title, occasion, url, chosen_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(user.id, recipientId, String(gift.itemId), gift.label, gift.occasion ?? null, `https://www.walmart.com/ip/${gift.itemId}`, `${gift.chosenOn ?? new Date().toISOString().slice(0, 10)} 12:00:00`);
      }
    }
    const runs = storyRuns() ?? {};
    // Oldest first, so the list shows them in the order the home page does.
    for (const story of [...research.stories].reverse()) {
      const run = runs[story.id];
      if (!run) continue;
      const { answers, errors } = validateAnswers(questionnaire, story.answers, { today: storyToday(story) });
      if (Object.keys(errors).length) continue;
      createStorySession(user, story, answers, run, { demo: story.id, finish: true });
    }
  }

  /** The brief is complete: save the recipient, then let the agent (or the fallback) choose. */
  function beginSearch(sessionId, userId) {
    const ready = attachRecipient(sessionId, userId, "running");
    startRun(ready, { kind: "first", userContent: buildFirstMessage(db, ready, research), displayText: null });
  }

  /**
   * A story with a prepared run: its products and first set go straight in. The agent gets the same first message it
   * would have had, and a short account of what was shown, so a later chat turn carries on from here.
   */
  function openPrepared(sessionId, userId, run) {
    const session = attachRecipient(sessionId, userId, "ready");
    db.prepare("UPDATE gift_sessions SET source = 'agent' WHERE id = ?").run(sessionId);
    const save = db.prepare("INSERT INTO session_products (session_id, item_id, product_json, detailed) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, item_id) DO NOTHING");
    for (const row of run.products ?? []) save.run(sessionId, String(row.product.id), json(row.product), row.detailed ? 1 : 0);
    const context = db.prepare("INSERT INTO messages (session_id, role, content_json) VALUES (?, ?, ?)");
    context.run(sessionId, "user", json(buildFirstMessage(db, session, research)));
    context.run(sessionId, "assistant", json(preparedSummary(run)));
    db.prepare("INSERT INTO recommendations (session_id, version, payload_json, change_note) VALUES (?, 1, ?, NULL)")
      .run(sessionId, json({ ...run.payload, prepared: { recordedAt: run.recordedAt } }));
    db.prepare("INSERT INTO messages (session_id, role, content_json, phase, ui_json) VALUES (?, 'assistant', '\"\"', 'ui', ?)").run(sessionId, json({ kind: "results", version: 1 }));
  }
  function preparedSummary(run) {
    const p = run.payload, line = (product, reason) => `item ${product.id} "${shortName(product.name)}" ${product.price}${reason ? ` - ${reason}` : ""}`;
    return [`I presented these recommendations (prepared for this demo; prices recorded ${String(run.recordedAt).slice(0, 10)}):`,
      p.topPick ? `Top pick: ${line(p.topPick.product, p.topPick.reason)}` : "No top pick.",
      `Other single gifts:\n${(p.alternatives ?? []).map(a => `- ${line(a.product, a.reason)}`).join("\n") || "none"}`,
      `Bundles:\n${(p.bundles ?? []).map(b => `- "${b.title}" (${b.total}): ${b.items.map(i => line(i)).join("; ")} - ${b.reason}`).join("\n") || "none"}`].join("\n");
  }

  /** Save the recipient (a new one gets a row now; it only becomes a saved card once the shopper says so) and set the status. */
  function attachRecipient(sessionId, userId, status) {
    const session = loadSession(sessionId, userId);
    const { _intake, ...answers } = session.answers;
    let recipientId = session.recipientId;
    if (recipientId == null) {
      // A new recipient gets a row now; it only becomes a saved card once the shopper says so.
      const name = answers.recipient_name || `My ${String(answers.relationship).toLowerCase()}`;
      recipientId = Number(db.prepare("INSERT INTO recipients (user_id, name, relationship, age, age_recorded_on, gender) VALUES (?, ?, ?, ?, date('now'), ?)")
        .run(userId, name, answers.relationship, answers.age ?? null, answers.gender ?? null).lastInsertRowid);
    }
    db.prepare("UPDATE gift_sessions SET brief_json = ?, recipient_id = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(json(answers), recipientId, status, sessionId);
    return loadSession(sessionId, userId);
  }

  const ownSession = (req, res) => {
    const session = loadSession(req.params.id, req.user.id);
    if (!session) res.status(404).json({ code: "NOT_FOUND" });
    return session;
  };
  app.get("/api/sessions/:id", requireUser, (req, res) => { const s = ownSession(req, res); if (s) res.json({ session: sessionView(s) }); });
  /**
   * A replayed story's old chat goes, and with it the gift it chose (so replays never pile up in a gift history) and its
   * recipient, unless the shopper saved that recipient's card or another chat uses it.
   */
  function replaceSession(old) {
    db.prepare("DELETE FROM gifts WHERE session_id = ?").run(old.id);
    deleteSession(old.id);
    if (old.recipientId != null && !db.prepare("SELECT 1 FROM gift_sessions WHERE recipient_id = ? LIMIT 1").get(old.recipientId)) {
      db.prepare("DELETE FROM recipients WHERE id = ? AND has_card = 0").run(old.recipientId);
    }
  }
  function deleteSession(id) {
    forgetGiftEntries(db, id);  // its "Already has" entries for the gift it chose go with it
    db.prepare("DELETE FROM gift_sessions WHERE id = ?").run(id);
    runs.delete(id);
  }
  app.delete("/api/sessions/:id", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    deleteSession(s.id);
    res.json({ ok: true });
  });
  app.get("/api/sessions/:id/recommendations/:version", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const row = db.prepare("SELECT version, payload_json, change_note FROM recommendations WHERE session_id = ? AND version = ?").get(s.id, Number(req.params.version));
    if (!row) return res.status(404).json({ code: "NOT_FOUND" });
    res.json({ recommendations: clientRec({ version: row.version, changeNote: row.change_note, ...parse(row.payload_json, {}) }, s.answers, s.id) });
  });

  app.get("/api/sessions/:id/events", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    const state = runState(s.id);
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`);
    for (const event of state.events) send(event);
    if (!state.active && !state.events.some(e => e.type === "done")) send({ type: "done", idle: true });
    state.listeners.add(send);
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => { clearInterval(ping); state.listeners.delete(send); });
  });

  function busy(session, res) {
    if (!runState(session.id).active) return false;
    res.status(409).json({ code: "BUSY", message: "Still working on the last request." });
    return true;
  }

  const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  const PHOTO_NOTE = "<photo>\nThe shopper attached this photo of something the recipient would like. Look for this or the closest thing at Walmart and let it guide the picks, within the brief. Say in one reason that it follows their photo.\n</photo>";
  /** Step 41: take the photo away again (the shopper changed their mind before the search). */
  app.delete("/api/sessions/:id/photo", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    db.prepare("DELETE FROM session_photos WHERE session_id = ?").run(s.id);
    res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
  });
  const intakeBusy = new Set();
  app.post("/api/sessions/:id/messages", requireUser, async (req, res) => {
    const s = ownSession(req, res); if (!s || busy(s, res)) return;
    const textValue = String(req.body?.text ?? "").trim().slice(0, 1200);
    if (s.status === "intake") {
      // Still collecting the brief: typed or spoken words, answers from the page's controls, or both.
      const formAnswers = req.body?.answers && typeof req.body.answers === "object" ? req.body.answers : null;
      // Step 41: a photo may come with an answer, or by itself. It is kept beside the chat and goes to the first search.
      const early = req.body?.image;
      const hasEarly = early && PHOTO_TYPES.includes(early.mediaType) && typeof early.data === "string" && early.data.length < 5_500_000;
      if (hasEarly) db.prepare("INSERT INTO session_photos (session_id, media_type, data) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET media_type = excluded.media_type, data = excluded.data, created_at = datetime('now')").run(s.id, early.mediaType, early.data);
      if (hasEarly && !textValue && !formAnswers) return res.json({ session: sessionView(loadSession(s.id, req.user.id)), photoKept: true });
      if (!textValue && !formAnswers) return res.status(400).json({ code: "EMPTY" });
      if (intakeBusy.has(s.id)) return res.status(409).json({ code: "BUSY", message: "Still working on the last message." });
      if (!takeMessage(req, res)) return;  // the public demo's daily allowance per account (step 12)
      intakeBusy.add(s.id);
      try {
        if (typeof req.body?.freshMode === "boolean") db.prepare("UPDATE gift_sessions SET fresh_mode = ? WHERE id = ?").run(req.body.freshMode ? 1 : 0, s.id);
        const known = s.recipientId ? db.prepare("SELECT name FROM recipients WHERE id = ?").get(s.recipientId)?.name : null;
        // Step 37 (O-4): in the public demo with INTAKE_DEFAULTS, an answer the controls leave empty takes its default.
        const result = await intakeTurn({ db, session: s, questionnaire, client: liveClient(), model: settings.model, text: textValue, formAnswers, userName: req.user.name, knownNames: [known],
          defaults: publicMode && settings.intakeDefaults ? INTAKE_DEFAULTS : null });
        if (result.usage) { const used = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, calls: 0 }; addUsage(used, result.usage); recordUsage(db, s.id, used, settings.model); }
        if (result.complete) beginSearch(s.id, req.user.id);
        return res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
      } catch (error) {
        console.error("intake failed:", error);
        return res.status(500).json({ code: "INTAKE_FAILED", message: "I'm sorry, that didn't go through on our side. Please try again." });
      } finally { intakeBusy.delete(s.id); }
    }
    const image = req.body?.image;
    const hasImage = image && PHOTO_TYPES.includes(image.mediaType) && typeof image.data === "string" && image.data.length < 5_500_000;
    if (!textValue && !hasImage) return res.status(400).json({ code: "EMPTY" });
    if (!takeMessage(req, res)) return;
    const content = hasImage
      ? [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
         { type: "text", text: textValue || "Here is a photo of something they would like. Please find this or the closest thing at Walmart." }]
      : textValue;
    startRun(s, { kind: "chat", userContent: content, displayText: hasImage ? `${textValue || "Find something like this"} [photo]` : textValue });
    res.status(202).json({ ok: true });
  });

  /**
   * A button under a "nothing found" line (step 25): raise the budget, try a related interest, stop avoiding something,
   * surprise me, or try again. The brief changes accordingly, the tap shows as the shopper's own line, and the search runs
   * again.
   */
  app.post("/api/sessions/:id/adjust", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s || busy(s, res)) return;
    if (s.status === "intake") return res.status(400).json({ code: "NOT_READY" });
    const { _intake, _prepared, ...answers } = s.answers;
    const change = applyAdjustment(answers, questionnaire, { action: String(req.body?.action ?? ""), value: req.body?.value });
    if (change.error) return res.status(400).json({ code: "INVALID_ADJUST", message: `I'm sorry, ${change.error.charAt(0).toLowerCase()}${change.error.slice(1)}` });
    if (!takeMessage(req, res)) return;
    db.prepare("UPDATE gift_sessions SET brief_json = ?, updated_at = datetime('now') WHERE id = ?").run(json({ ...s.answers, ...change.answers, ...(change.answers.exclusions == null ? { exclusions: undefined } : {}) }), s.id);
    const fresh = loadSession(s.id, req.user.id);
    startRun(fresh, { kind: "first", userContent: buildFirstMessage(db, fresh, research), displayText: change.label, surprise: req.body?.action === "surprise" });
    res.status(202).json({ ok: true, label: change.label });
  });

  app.post("/api/sessions/:id/feedback", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const itemId = String(req.body?.itemId ?? ""), signal = req.body?.signal;
    const row = db.prepare("SELECT product_json FROM session_products WHERE session_id = ? AND item_id = ?").get(s.id, itemId);
    if (!row || !["like", "not_fit", "similar", "owns"].includes(signal)) return res.status(400).json({ code: "INVALID_FEEDBACK" });
    const product = JSON.parse(row.product_json), name = shortName(product.name);
    db.prepare("INSERT INTO item_feedback (session_id, item_id, signal) VALUES (?, ?, ?)").run(s.id, itemId, signal);
    if (signal === "like") return res.json({ ok: true });
    if (busy(s, res)) return;
    if (!client) {
      // Without the agent we can still take an item off the board.
      const current = latestRecommendation(s.id);
      if (current && signal !== "similar") {
        const next = { ...current, alternatives: current.alternatives.filter(a => a.product.id !== itemId), bundles: current.bundles.filter(b => !b.items.some(i => i.id === itemId)) };
        if (current.topPick?.product.id === itemId) {
          const promoted = next.alternatives.shift();
          next.topPick = promoted ? { product: promoted.product, headline: "Our next best match", reason: promoted.reason, matchedInterests: promoted.matchedInterest ? [promoted.matchedInterest] : [] } : null;
        }
        delete next.version; delete next.changeNote;
        const ctx = createRunContext({ db, walmart, momentum, trendTable, categorySignals, session: s, limits: settings.limits });
        saveRecommendations(ctx, next, `Removed ${name}.`);
      }
      return res.json({ ok: true, updated: true });
    }
    const messages = {
      not_fit: `[card button] Not a fit: item ${itemId} ("${name}"). Replace it and steer away from similar items.`,
      similar: `[card button] More like this: item ${itemId} ("${name}"${product.categoryId ? `, category_id ${product.categoryId}` : ""}). Show similar options.`,
      owns: `[card button] They already have this: item ${itemId} ("${name}"). Replace it, and add it to the owned list on the preference card if this recipient has one.`
    };
    if (!takeMessage(req, res)) return;
    const labels = { not_fit: `Not a fit: ${name}`, similar: `More like: ${name}`, owns: `They already have: ${name}` };
    startRun(s, { kind: "chat", userContent: messages[signal], displayText: labels[signal] });
    res.status(202).json({ ok: true });
  });

  // Refresh one side at once: the rest of that side is swapped in place (same version, no chat rows), the top choice and
  // the other side stay. Most refreshes come from the agent's reserve or products already found, so no outside call is made.
  app.post("/api/sessions/:id/refresh", requireUser, async (req, res) => {
    const s = ownSession(req, res); if (!s || busy(s, res)) return;
    const side = ["single", "bundle"].includes(req.body?.side) ? req.body.side : null;
    if (!side) return res.status(400).json({ code: "INVALID_SIDE" });
    const current = latestRecommendation(s.id);
    if (!current) return res.status(400).json({ code: "NO_RESULTS", message: "There are no picks to refresh yet." });
    try {
      const ctx = createRunContext({ db, walmart, momentum, trendTable, categorySignals, session: s, limits: settings.limits });
      const next = await refreshSide(ctx, side, current);
      if (!next) return res.json({ refreshed: false, recommendations: clientRec(current, s.answers, s.id) });
      const { version, changeNote, ...payload } = next;
      db.prepare("UPDATE recommendations SET payload_json = ? WHERE session_id = ? AND version = ?").run(json(payload), s.id, version);
      res.json({ refreshed: true, recommendations: clientRec(next, s.answers, s.id) });
    } catch (error) {
      console.error("refresh failed:", error);
      res.status(500).json({ code: "REFRESH_FAILED", message: "I'm sorry, that refresh didn't work on our side. Please try again." });
    }
  });

  // ---- the gift box (step 26) ------------------------------------------------
  // Gifts go into the box several at a time and can be taken out again; nothing is recorded until Save. Check out is a
  // demonstration: it saves if needed and marks the chat, and no order is placed.
  const CHECKOUT_NOTE = "Demo checkout: no order is placed and nothing is charged.";
  const boxRow = id => db.prepare("SELECT box_json, checked_out_at FROM gift_sessions WHERE id = ?").get(id) ?? {};
  /** The box's entries: what was added, or (a chat from before the box, or after the old Choose) the saved choice. */
  function boxEntries(sessionId) {
    const stored = parse(boxRow(sessionId).box_json, null);
    if (Array.isArray(stored)) return stored;
    return db.prepare("SELECT item_id FROM gifts WHERE session_id = ? ORDER BY id").all(sessionId).map(g => ({ itemId: g.item_id, bundle: null }));
  }
  const writeBox = (sessionId, entries) => db.prepare("UPDATE gift_sessions SET box_json = ?, updated_at = datetime('now') WHERE id = ?").run(json(entries), sessionId);
  const sessionProduct = (sessionId, itemId) => { const row = db.prepare("SELECT product_json FROM session_products WHERE session_id = ? AND item_id = ?").get(sessionId, String(itemId)); return row ? JSON.parse(row.product_json) : null; };
  /** "A", "A and B", "A, B and C", "A, B and 2 more". */
  const chosenTitle = names => names.length <= 1 ? names[0] ?? "" : names.length === 2 ? `${names[0]} and ${names[1]}`
    : names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  function boxView(session) {
    const entries = boxEntries(session.id), row = boxRow(session.id);
    const savedRows = db.prepare("SELECT item_id, title, price, image FROM gifts WHERE session_id = ? ORDER BY id").all(session.id);
    const items = entries.map(e => {
      const p = sessionProduct(session.id, e.itemId), g = savedRows.find(r => r.item_id === String(e.itemId));
      return { itemId: String(e.itemId), title: p ? shortName(p.name) : g?.title ?? "A gift", price: p?.price ?? g?.price ?? null, image: p?.thumbnail || p?.image || g?.image || null, bundle: e.bundle ?? null };
    });
    const total = Math.round(items.reduce((sum, i) => sum + (Number(i.price) || 0), 0) * 100) / 100;
    const ids = list => [...list].map(String).sort().join(",");
    const saved = items.length > 0 && ids(items.map(i => i.itemId)) === ids(savedRows.map(r => r.item_id));
    return { items, total, budget: Number(session.answers.budget) || null, saved, checkedOutAt: row.checked_out_at ?? null, note: CHECKOUT_NOTE };
  }
  const boxFixed = (s, res) => {
    if (!boxRow(s.id).checked_out_at) return false;
    res.status(409).json({ code: "CHECKED_OUT", message: "I'm sorry, this box is checked out, so its gifts can't change now." });
    return true;
  };

  app.post("/api/sessions/:id/box", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s || boxFixed(s, res)) return;
    const entries = boxEntries(s.id), has = id => entries.some(e => String(e.itemId) === String(id));
    if (req.body?.bundleIndex != null) {
      const bundle = latestRecommendation(s.id)?.bundles?.[Number(req.body.bundleIndex)];
      if (!bundle) return res.status(400).json({ code: "INVALID_BUNDLE" });
      for (const p of bundle.items) if (!has(p.id)) entries.push({ itemId: String(p.id), bundle: bundle.title });
    } else {
      const product = sessionProduct(s.id, req.body?.itemId ?? "");
      if (!product) return res.status(400).json({ code: "INVALID_ITEM" });
      if (!has(product.id)) entries.push({ itemId: String(product.id), bundle: null });
    }
    writeBox(s.id, entries);
    res.json({ box: boxView(s) });
  });
  app.delete("/api/sessions/:id/box/:itemId", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s || boxFixed(s, res)) return;
    writeBox(s.id, boxEntries(s.id).filter(e => String(e.itemId) !== String(req.params.itemId)));
    res.json({ box: boxView(s) });
  });
  app.post("/api/sessions/:id/box/save", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s || boxFixed(s, res)) return;
    if (!saveBox(req, s)) return res.status(400).json({ code: "BOX_EMPTY", message: "I'm sorry, the box is empty, so there's nothing to save yet. Add a gift to begin." });
    res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
  });
  app.post("/api/sessions/:id/checkout", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    if (!boxRow(s.id).checked_out_at) {
      const box = boxView(s);
      if (!box.items.length) return res.status(400).json({ code: "BOX_EMPTY", message: "I'm sorry, the box is empty, so there's nothing to check out yet. Add a gift to begin." });
      if (!box.saved) saveBox(req, s);
      db.prepare("UPDATE gift_sessions SET checked_out_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(s.id);
    }
    res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
  });

  // The older Choose (one gift or one bundle at once) still works: it fills the box with that choice and saves it.
  app.post("/api/sessions/:id/choose", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s || boxFixed(s, res)) return;
    let entries;
    if (req.body?.bundleIndex != null) {
      const bundle = latestRecommendation(s.id)?.bundles?.[Number(req.body.bundleIndex)];
      if (!bundle) return res.status(400).json({ code: "INVALID_BUNDLE" });
      entries = bundle.items.map(p => ({ itemId: String(p.id), bundle: bundle.title }));
    } else {
      const product = sessionProduct(s.id, req.body?.itemId ?? "");
      if (!product) return res.status(400).json({ code: "INVALID_ITEM" });
      entries = [{ itemId: String(product.id), bundle: null }];
    }
    writeBox(s.id, entries);
    saveBox(req, s);
    res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
  });

  /**
   * Save what is in the box, as choosing did for one gift: gift history (the calendar marker is the day of Save),
   * "Already has" and the draft of the recipient's card, and one card message that fits all the gifts. A second Save
   * replaces the first. Returns false when the box is empty.
   */
  function saveBox(req, s) {
    const entries = boxEntries(s.id);
    const products = entries.map(e => sessionProduct(s.id, e.itemId)).filter(Boolean);
    if (!products.length) return false;
    writeBox(s.id, products.map(p => entries.find(e => String(e.itemId) === String(p.id))));
    recordChoice(req.user, s, products);
    const bundleTitles = [...new Set(entries.map(e => e.bundle).filter(Boolean))];
    const label = products.length === 1 ? `item ${products[0].id} ("${shortName(products[0].name)}")`
      : `${products.length} gifts together${bundleTitles.length === 1 && entries.every(e => e.bundle === bundleTitles[0]) ? ` (the bundle "${bundleTitles[0]}")` : ""}: ${products.map(p => `item ${p.id} ("${shortName(p.name)}")`).join(", ")}`;
    const prepared = s.answers._prepared?.greeting;
    // A story saving its own gift at the end plays from its data: no Claude.
    const scripted = Boolean(req.body?.scripted && s.answers.story_id);
    if (prepared) {
      const style = req.body?.style === "minimal" ? "minimal" : "warm", occasion = String(s.answers.occasion ?? "Just because");
      db.prepare("INSERT INTO greeting_messages (session_id, occasion, style, body, item_id, card_key) VALUES (?, ?, ?, ?, ?, ?)")
        .run(s.id, occasion, style, prepared, products[0].id, cardKeyFor(occasion, style));
    }
    if (s.recipientId != null && client && !scripted && !runState(s.id).active) {
      const several = products.length > 1;
      startRun(s, { kind: "chat", displayText: several ? `Chose ${products.length} gifts` : `Chose: ${shortName(products[0].name)}`,
        userContent: `[card button] The shopper chose ${label} as the gift${several ? "s" : ""}. Change their preference card (update_preference_card, target "recipient") only if this conversation taught something lasting about them that the card does not already say: something the shopper said in their own words (source "shopper_said"), or a clear pattern in what they asked for or turned down (source "inferred"). Never add their age, relationship or gender, nor the occasion, the budget or the delivery date: the card already keeps who they are. Take nothing from the gift${several ? "s" : ""} just chosen: ${several ? "they are" : "it is"} already under Already has as given by the shopper, so add no like and no note about that kind of thing, and do not change or mention that entry. Add nothing the card already says in other words. When there is nothing new, make no card change at all and do not call the tool. ${prepared ? "The card message is already written, so do not write one." : `Then write a short, warm gift message to go with ${several ? "all of these gifts together (one message that fits the chosen gifts, without listing each one and without naming things that were not chosen)" : "it"} using present_message (style "${req.body?.style === "minimal" ? "minimal" : "warm"}").`} Do not present new recommendations. Reply with one short, glad sentence.` });
    }
    return true;
  }

  /** The chosen gift goes on the recipient's history (in place of an earlier choice in this chat) and drafts their card. */
  function recordChoice(user, s, products) {
    db.prepare("DELETE FROM gifts WHERE session_id = ?").run(s.id);
    const save = db.prepare("INSERT INTO gifts (user_id, recipient_id, session_id, item_id, title, price, occasion, image, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const product of products) save.run(user.id, s.recipientId, s.id, product.id, shortName(product.name), product.price, s.answers.occasion, product.thumbnail, product.url);
    if (s.recipientId != null) {
      // A story's own card takes the questionnaire's entries at once (no "waiting for you" list), keeping the shopper's changes.
      const story = Boolean(s.answers.story_id) && db.prepare("SELECT demo FROM recipients WHERE id = ?").get(s.recipientId)?.demo === `story:${s.answers.story_id}`;
      const owns = story ? research.stories.find(st => st.id === s.answers.story_id)?.demo?.owns ?? [] : [];
      draftFromAnswers(db, { userId: user.id, recipientId: s.recipientId, sessionId: s.id, answers: s.answers, story, owns });
      // What was just given goes under "Already has" too (in place of this chat's earlier choice).
      draftFromGifts(db, { userId: user.id, recipientId: s.recipientId, sessionId: s.id, names: products.map(p => productShortName(p.name)), story });
      draftFromFeedback(db, { userId: user.id, recipientId: s.recipientId, sessionId: s.id });
    }
  }

  // One product in full, for the detail drawer: the saved product plus a few customer reviews.
  app.get("/api/sessions/:id/items/:itemId", requireUser, async (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const row = db.prepare("SELECT product_json FROM session_products WHERE session_id = ? AND item_id = ?").get(s.id, String(req.params.itemId));
    if (!row) return res.status(404).json({ code: "NOT_FOUND" });
    let reviews = null;
    try { const { cached, ...rest } = await walmart.reviews(String(req.params.itemId)); reviews = rest; } catch { /* reviews are optional */ }
    const product = JSON.parse(row.product_json);
    res.json({ product: { ...product, trending: flagOf(product, s.answers, s.id) }, reviews });
  });

  app.post("/api/sessions/:id/greeting", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const body = String(req.body?.text ?? "").trim().slice(0, 700);
    if (!body) return res.status(400).json({ code: "EMPTY", message: "I'm sorry, I couldn't save a card without words. Write a line or two, then save again." });
    const style = req.body?.style === "minimal" ? "minimal" : "warm", occasion = String(req.body?.occasion || s.answers.occasion);
    // Only a card from the list; anything else falls back to the occasion's card. An empty From line means none.
    const card = greetingCards().some(c => c.key === req.body?.cardKey) ? req.body.cardKey : cardKeyFor(occasion, style);
    const from = typeof req.body?.from === "string" ? req.body.from.replace(/\s+/g, " ").trim().slice(0, 60) : null;
    // A border from the list (step 28); anything else (or none) is saved as none.
    const frame = cardFrames().some(f => f.key === req.body?.frame) ? req.body.frame : null;
    // A sticker set from the list (step 29); anything else (or none) is saved as none.
    const sticker = cardStickers().some(st => st.key === req.body?.sticker) ? req.body.sticker : null;
    // The shopper pressed Save: this one is saved, and shows on the recipient's preference card.
    db.prepare("INSERT INTO greeting_messages (session_id, occasion, style, body, item_id, card_key, sign_off, saved, frame, sticker) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)")
      .run(s.id, occasion, style, body, req.body?.itemId ? String(req.body.itemId) : null, card, from, frame, sticker);
    if (req.body?.rememberStyle) addEntry(db, { userId: req.user.id, recipientId: null, section: "message_sample", value: body, source: "shopper_said" });
    res.json({ greeting: latestGreeting(s.id) });
  });

  // The card was sent (step 19): the time goes on the latest saved card (never the address), and the first time the
  // concierge closes the chat with a line chosen by occasion. No Claude call. The shopper sees the recipient's name; the
  // copy kept for the model has neither name nor address.
  /** The card went out (emailed from Gmail, or a story's made-up address): its time, and the first time the closing line. */
  function markSent(s, savedId) {
    db.prepare("UPDATE greeting_messages SET sent_at = datetime('now') WHERE id = ?").run(savedId);
    const closed = db.prepare("SELECT 1 FROM messages WHERE session_id = ? AND ui_json LIKE '%\"closing\"%' LIMIT 1").get(s.id);
    if (!closed) {
      const recipient = s.recipientId != null ? db.prepare("SELECT name, has_card FROM recipients WHERE id = ?").get(s.recipientId) : null;
      const name = [recipient?.name, s.answers.recipient_name].find(n => n && !/^My /.test(n)) ?? null;
      db.prepare("INSERT INTO messages (session_id, role, content_json, display_text, ui_json) VALUES (?, 'assistant', ?, ?, ?)")
        .run(s.id, json([{ type: "text", text: CLOSING_FOR_MODEL }]), closingLine({ occasion: s.answers.occasion, name, onCard: Boolean(recipient?.has_card) }), json({ kind: "closing" }));
    }
  }
  const savedCardRow = sessionId => db.prepare("SELECT * FROM greeting_messages WHERE session_id = ? AND saved = 1 ORDER BY id DESC LIMIT 1").get(sessionId);
  app.post("/api/sessions/:id/sent", requireUser, (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const saved = savedCardRow(s.id);
    if (!saved) return res.status(400).json({ code: "NOT_SAVED", message: "I'm sorry, the card needs saving before it can be sent. Press Save, then Send." });
    markSent(s, saved.id);
    res.json({ session: sessionView(loadSession(s.id, req.user.id)) });
  });

  // ---- Gmail (step 23) ------------------------------------------------------
  // Connect: Google's own consent page (gmail.send, openid, email), then back here with a code checked against the state
  // kept in a signed short-lived cookie. Only the refresh token is stored, sealed with MAIL_TOKEN_KEY.
  const redirectUri = () => `${mail.publicUrl}/api/mail/google/callback`;
  const accessTokens = new Map();  // userId -> { token, expires }: in memory only
  const mailAccount = userId => db.prepare("SELECT user_id, email, refresh_token_enc FROM mail_accounts WHERE user_id = ?").get(userId) ?? null;
  // Cards sent today, by one account or the whole site, through the shopper's own mailbox ('own', and rows from before
  // step 27) or the prototype's ('default'). Each kind has its own limits.
  const sentToday = (userId, sender = "own") => db.prepare(`SELECT COUNT(*) AS n FROM mail_log WHERE day = ? AND ${sender === "default" ? "sender = 'default'" : "(sender IS NULL OR sender = 'own')"}${userId != null ? " AND user_id = ?" : ""}`)
    .get(...[today(), ...(userId != null ? [userId] : [])]).n;
  /**
   * The prototype's own mailbox (step 27), or null: its address and sealed refresh token, from MAIL_DEFAULT_TOKEN or, when
   * only MAIL_DEFAULT_EMAIL is set, from the local database's connected account with that address.
   */
  const defaultSender = () => {
    if (!mail.available || !mail.defaultEmail) return null;
    const sealed = mail.defaultToken ?? db.prepare("SELECT refresh_token_enc FROM mail_accounts WHERE lower(email) = ? ORDER BY connected_at DESC LIMIT 1").get(mail.defaultEmail)?.refresh_token_enc;
    return sealed ? { email: mail.defaultEmail, refresh_token_enc: sealed } : null;
  };
  const mailStatus = userId => {
    const account = mail.available ? mailAccount(userId) : null, fallback = account ? null : defaultSender();
    const left = !mail.available ? 0 : account || !fallback ? Math.min(mail.perAccount - sentToday(userId), mail.total - sentToday(null))
      : Math.min(mail.defaultPerUser - sentToday(userId, "default"), mail.defaultTotal - sentToday(null, "default"));
    return { available: mail.available, connected: Boolean(account), email: account?.email ?? null,
      // Step 27: when the shopper has not connected their own, cards go from this address.
      ...(fallback ? { defaultEmail: fallback.email } : {}),
      // Step 37 (O-3): and, in the public demo, go to this recipient when no address is typed.
      ...(fallback && publicMode && mail.defaultTo ? { defaultTo: mail.defaultTo } : {}), leftToday: Math.max(0, left) };
  };
  async function forgetMail(userId) {
    const account = mailAccount(userId);
    accessTokens.delete(userId);
    if (!account) return;
    db.prepare("DELETE FROM mail_accounts WHERE user_id = ?").run(userId);
    if (mail.available) { try { await google.revoke({ token: unseal(mail.key, account.refresh_token_enc) }); } catch { /* deleted here anyway */ } }
  }
  const oauthMac = value => crypto.createHmac("sha256", secret).update(`oauth:${value}`).digest("base64url");
  const safeReturn = hash => (/^#\/[A-Za-z0-9/?=&%._-]{0,200}$/.test(String(hash ?? "")) ? String(hash) : "#/me");
  const backTo = (res, hash, result) => res.redirect(302, `/?mail=${result}${safeReturn(hash)}`);

  app.get("/api/mail/google/start", requireUser, (req, res) => {
    if (!mail.available) return res.status(404).json({ code: "MAIL_OFF" });
    const state = crypto.randomBytes(24).toString("base64url"), back = safeReturn(req.query.return);
    const value = `${req.user.id}~${state}~${Buffer.from(back).toString("base64url")}`;
    res.setHeader("set-cookie", `gc_oauth=${value}.${oauthMac(value)}; ${cookieFlags(req, 600, "/api/mail/google")}`);
    res.redirect(302, google.authUrl({ clientId: mail.clientId, redirectUri: redirectUri(), state }));
  });
  app.get("/api/mail/google/callback", requireUser, async (req, res) => {
    const raw = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith("gc_oauth="))?.slice(9) ?? "";
    const dot = raw.lastIndexOf("."), value = raw.slice(0, dot), mac = raw.slice(dot + 1);
    res.setHeader("set-cookie", `gc_oauth=; ${cookieFlags(req, 0, "/api/mail/google")}`);
    const [userId, state, backB64] = value.split("~");
    const back = backB64 ? Buffer.from(backB64, "base64url").toString("utf8") : "#/me";
    const expected = dot > 0 && mac.length === oauthMac(value).length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(oauthMac(value)));
    // A state that does not match (or another account's) is refused, and nothing changes.
    if (!mail.available || !expected || Number(userId) !== req.user.id || typeof req.query.state !== "string" || req.query.state !== state) return res.status(400).json({ code: "BAD_STATE" });
    if (req.query.error || typeof req.query.code !== "string") return backTo(res, back, "failed");  // cancelled on Google's page
    try {
      const got = await google.exchange({ clientId: mail.clientId, clientSecret: mail.clientSecret, redirectUri: redirectUri(), code: req.query.code });
      // Every box ticked on the consent page (Google lets the shopper untick the send permission), and a token to keep.
      if (!got.refreshToken || !got.scopes.includes(GMAIL_SCOPES[0]) || !got.email) {
        await google.revoke({ token: got.refreshToken ?? got.accessToken });
        return backTo(res, back, "failed");
      }
      db.prepare(`INSERT INTO mail_accounts (user_id, provider, email, refresh_token_enc) VALUES (?, 'google', ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, refresh_token_enc = excluded.refresh_token_enc, connected_at = datetime('now')`)
        .run(req.user.id, String(got.email).toLowerCase(), seal(mail.key, got.refreshToken));
      accessTokens.set(req.user.id, { token: got.accessToken, expires: Date.now() + (got.expiresIn - 60) * 1000 });
      return backTo(res, back, "connected");
    } catch (error) {
      console.warn(`Gmail connection failed (${error.code ?? "error"})`);  // never the code, a token or the secret
      return backTo(res, back, "failed");
    }
  });
  app.post("/api/mail/disconnect", requireUser, async (req, res) => {
    await forgetMail(req.user.id);
    res.json({ mail: mailStatus(req.user.id) });
  });

  /** An access token for this account (a user id, or "default" for the prototype's mailbox): from memory, or fresh. */
  async function accessToken(key, account, { renew = false } = {}) {
    const held = accessTokens.get(key);
    if (held && !renew && held.expires > Date.now()) return held.token;
    const got = await google.refresh({ clientId: mail.clientId, clientSecret: mail.clientSecret, refreshToken: unseal(mail.key, account.refresh_token_enc) });
    accessTokens.set(key, { token: got.accessToken, expires: Date.now() + (got.expiresIn - 60) * 1000 });
    return got.accessToken;
  }

  // Send the card from the shopper's Gmail. The words are the chat's latest saved card, never the request's; the address
  // is used for this message only (not stored, hashed, logged or given to the model). A repeat within 10 s gets the first
  // answer and sends nothing.
  const recentSends = new Map();  // sessionId -> { at, promise }
  app.post("/api/sessions/:id/send-card", requireUser, async (req, res) => {
    const s = ownSession(req, res); if (!s) return;
    const recent = recentSends.get(s.id);
    if (recent && Date.now() - recent.at < 10_000) { const { status, body } = await recent.promise; return res.status(status).json(body); }
    const promise = sendCardMail(req.user, s, req.body ?? {}).catch(error => {
      console.warn(`card email failed (${error.code ?? "error"})`);
      return { status: 200, body: { ok: false, code: "FAILED" } };
    });
    recentSends.set(s.id, { at: Date.now(), promise });
    const { status, body } = await promise;
    // Only a message that went out is remembered for the repeat window; anything refused can be tried again at once.
    if (!(status === 200 && body.ok && !body.example)) recentSends.delete(s.id);
    res.status(status).json(body);
  });
  async function sendCardMail(user, s, { to, image }) {
    // Outcomes the page handles (not set up, not connected, limit, reconnect, failed) answer 200 with ok: false; a request
    // that is wrong in itself (address, picture, nothing saved) answers 400.
    const fail = (code, status = 200) => ({ status, body: { ok: false, code } });
    // Step 37 (O-3): no address typed, a default recipient set, and the prototype's mailbox in use for this shopper (not
    // their own Gmail): the card goes to the default recipient. The address is never stored or logged. It is a setting,
    // not something typed, so the example-address rule (which keeps the stories' made-up addresses from being sent) is
    // not applied to it.
    const own = mail.available ? mailAccount(user.id) : null, fallback = own ? null : defaultSender();
    const toDefault = String(to ?? "").trim() === "" && publicMode && Boolean(mail.defaultTo) && Boolean(fallback);
    if (!toDefault && !singleAddress(to)) return fail("INVALID", 400);
    const address = toDefault ? mail.defaultTo : to.trim();
    const saved = savedCardRow(s.id);
    if (!saved) return fail("NOT_SAVED", 400);
    if (!toDefault && isExampleAddress(address)) return { status: 200, body: { ok: true, example: true } };  // nobody is there: never sent
    if (!mail.available) return fail("MAIL_OFF");
    // The shopper's own mailbox first; without one, the prototype's (step 27); without either, connect first.
    const account = own ?? fallback, sender = own ? "own" : "default";
    if (!account) return fail("NOT_CONNECTED");
    const jpeg = cardJpeg(image);
    if (!jpeg) return fail("INVALID", 400);
    if (own && (sentToday(user.id) >= mail.perAccount || sentToday(null) >= mail.total)) return fail("LIMIT");
    if (!own && sentToday(user.id, "default") >= mail.defaultPerUser) return fail("DEFAULT_LIMIT");
    if (!own && sentToday(null, "default") >= mail.defaultTotal) return fail("DEFAULT_SITE_LIMIT");
    const shopper = db.prepare("SELECT name FROM users WHERE id = ?").get(user.id)?.name ?? "";
    const raw = Buffer.from(buildMessage({ fromEmail: account.email, fromName: displayName(saved.sign_off, shopper), to: address,
      subject: subjectFor(saved.occasion), words: saved.body, signOff: saved.sign_off, jpeg }), "utf8").toString("base64url");
    const tokenKey = own ? user.id : "default";
    try {
      let token = await accessToken(tokenKey, account);
      try { await google.send({ accessToken: token, raw }); }
      catch (error) {
        if (error.code !== "UNAUTHORIZED") throw error;
        token = await accessToken(tokenKey, account, { renew: true });  // an access token Google had already retired
        await google.send({ accessToken: token, raw });
      }
    } catch (error) {
      if (!own) {
        // The prototype's mailbox refused or failed: nothing is deleted, the card stays saved, and the shopper can use
        // their own Gmail instead. Logged without any address.
        accessTokens.delete("default");
        console.warn(`default sender failed (${error.code ?? "error"})`);
        return fail("DEFAULT_FAILED");
      }
      if (error.code === "RECONNECT") {
        // Revoked at Google, or expired (Testing mode keeps a connection for 7 days): connect again.
        accessTokens.delete(user.id);
        db.prepare("DELETE FROM mail_accounts WHERE user_id = ?").run(user.id);
        return fail("RECONNECT");
      }
      throw error;
    }
    db.prepare("INSERT INTO mail_log (user_id, session_id, day, sender) VALUES (?, ?, ?, ?)").run(user.id, s.id, today(), sender);
    markSent(s, saved.id);
    const view = sessionView(loadSession(s.id, user.id));
    return { status: 200, body: { ok: true, sentAt: view.greeting?.sentAt ?? null, session: view, mail: mailStatus(user.id), ...(toDefault ? { toDefault: true } : {}) } };
  }

  // ---- development check for the Walmart data layer -----------------------
  app.get("/api/dev/search", requireUser, async (req, res) => {
    try {
      const result = await walmart.search({ query: String(req.query.q ?? ""), maxPrice: Number(req.query.max) || undefined, sort: String(req.query.sort ?? "relevance"), limit: 12 });
      res.json({ ...result, callsToday: walmart.callsToday() });
    } catch (error) { res.status(502).json({ code: error.code ?? "ERROR", message: error.message }); }
  });

  app.use(express.static(settings.webDir, { extensions: ["html"] }));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });  // a writable folder of its own in the container
  // Step 40: with a backup bucket, the saved database is fetched before it is opened.
  const backup = config.backup.bucket ? createBackup({ ...config.backup, file: config.dbFile, token: metadataToken() }) : null;
  const restored = backup ? await backup.restore() : null;
  const db = openDb(config.dbFile);
  const walmart = createWalmart({ db, ...config.walmart, dailyLimit: config.publicMode ? config.caps.walmartCallsPerDay : null });
  let client = null;
  if (config.hasClaudeCredential) client = createClaudeClient();
  const research = loadResearch(path.join(config.webDir, "..", "research"), { trendSupplement: config.trendSupplementFile });
  const trendTable = [...loadTrendTable(config.trendsFile), ...research.trends];
  const storyRuns = storyRunsFromFile(config.storyRunsFile);
  const app = createApp({ db, walmart, client, momentum: createMomentum({ db }), trendTable, research, questionnaire: loadQuestionnaire(), storyRuns });
  if (config.publicMode && !config.accessCode) console.warn("PUBLIC_MODE is on without ACCESS_CODE: the site is open to anyone.");
  // Step 37 (O-1): which it is: behind the code, behind the code until a time, or open. An unreadable time is "no end".
  const until = config.accessCodeUntil ? accessCodeEnd(config.accessCodeUntil) : null;
  if (config.publicMode && config.accessCode && config.accessCodeUntil && until == null) console.warn(`ACCESS_CODE_UNTIL is not a readable time ("${config.accessCodeUntil}"): the code has no end.`);
  const gateLine = !config.accessCode ? ", WITHOUT an access code)" : until == null ? ", behind the access code)" : Date.now() >= until ? `, open: the access code ended at ${new Date(until).toISOString()})` : `, behind the access code until ${new Date(until).toISOString()})`;
  // Step 40: a copy goes out shortly after every request that can write, on a timer, and once more at the stop signal.
  const server = http.createServer((req, res) => {
    if (backup && req.method !== "GET" && req.method !== "HEAD") res.on("finish", () => backup.soon(db));
    app(req, res);
  });
  if (backup) {
    backup.start(db, config.backup.seconds);
    let stopping = false;
    for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, async () => {
      if (stopping) return; stopping = true;
      const result = await backup.finish(db).catch(() => "failed");
      console.log(`Backup at ${signal}: ${result}`);
      process.exit(0);
    });
  }
  server.listen(config.port, config.host, () => {
    if (backup) console.log(`  Data: ${restored === "restored" ? `restored from the backup (${backup.state.bytes} bytes)` : restored === "empty" ? "no backup yet, starting empty; copies will be saved" : "THE BACKUP COULD NOT BE FETCHED: starting empty and saving nothing, so the saved copy stays as it is"}`);
    console.log(`Gift Concierge: http://${config.host}:${config.port}${config.publicMode ? " (public demo" + gateLine : ""}`);
    console.log(`  Walmart API: ${walmart.configured ? "configured" : "NOT configured (set WALMART_* in .env)"}`);
    console.log(`  Team research: ${research.trends.length} trend keywords, ${research.concepts.length} gift ideas by age, ${research.stories.length} demo stories, ${Object.keys(storyRuns() ?? {}).length} prepared`);
    console.log(`  Claude agent: ${client ? config.model : "offline (add ANTHROPIC_API_KEY to .env); using rule-based picks"}`);
    console.log(mailSettings().available ? "  Email: Gmail connection available" : "  Email: off");
  });
}
