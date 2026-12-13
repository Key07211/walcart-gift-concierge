// Gift Concierge front end. Plain modules, no build step.
// Pages: the Walmart home shell (entry), the concierge home, the gift chat, preference cards, my data.
import { isExampleAddress } from "./mail.js";
import { CARD, cardFontFor, cardTextLayout, fromFontFor, fromLineLayout, frameFace } from "./card-layout.js";
import { drawFrame, isThickFrame, loadImage } from "./card-frames.js";
import { coverBusy, dropCover, ease, packIntoBox, pageIn, reduceMotion, staggerIn, unwrap, wrapUp } from "./motion.js";
import { pageMode, pictureMemory } from "./transitions.js";
import { trendSentence, trendSource } from "./trend-text.js";
const app = document.getElementById("app");
const nav = document.getElementById("nav");
const SPARK = '<svg class="spark" viewBox="0 0 48 48" aria-hidden="true"><use href="#spark-shape"/></svg>';
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => "$" + Number(n).toFixed(2);
const shortMoney = n => money(n).replace(/\.00$/, "");
const shortName = name => String(name).split(/,| - | – /)[0].slice(0, 70);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Dates the way an English reader expects them: "Dec 6, 2026". Takes YYYY-MM-DD, or a UTC date and time from the server. */
function fmtDate(value, month = "short") {
  const text = String(value ?? ""), day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(text.replace(" ", "T") + (/[zZ]$/.test(text) ? "" : "Z"));
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month, day: "numeric", year: "numeric" });
}
/** The next time this month and day comes round, on or after a given day. */
function nextDate(month, day, minIso) {
  const pad = n => String(n).padStart(2, "0"), min = /^\d{4}-\d{2}-\d{2}$/.test(minIso ?? "") ? minIso : new Date().toISOString().slice(0, 10);
  const year = Number(min.slice(0, 4)), iso = `${year}-${pad(month)}-${pad(day)}`;
  return iso >= min ? iso : `${year + 1}-${pad(month)}-${pad(day)}`;
}
const state = {
  user: null, agent: null, questionnaire: null, fields: [], backgrounds: {}, cardStyles: [], greetingCards: [], stream: null, session: null, progress: [],
  stories: [], storyCards: {}, home: null, packing: false, seasonal: null, seasonalOn: true, today: null, calendar: null, attachment: null, openBundles: new Set(), greeting: null, door: "both", sending: false, pendingText: null, enterResults: false, recipient: null, partial: null, pickKeys: new Set(), finishing: false,
  style: "warm"  // the page always uses the painted backgrounds
};

/** Step 38: a phone (the stylesheet's phone block uses the same width). Desktop and tablet keep today's behaviour. */
const PHONE = matchMedia("(max-width: 600px)");
const onPhone = () => PHONE.matches;
/** Step 38 (R4): on a phone the two sides stack, so "Side by side" shows the single gifts. */
const doorShown = door => (onPhone() && door === "both" ? "single" : door);
/** Step 37: a browser that signed out (or deleted its account) is never signed in again by itself. Kept until site data is cleared. */
const SIGNED_OUT = "gc-signed-out";
async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && state.user) {
    state.user = null;
    // Step 39: in the public demo the page signs the visitor in again by itself (see recoverSignIn); elsewhere the sign-in form.
    if (autoName && path !== "/api/login" && !localStorage.getItem(SIGNED_OUT)) await recoverSignIn();
    else { location.hash = "#/gifts"; route(); }
  }
  if (!response.ok) throw Object.assign(new Error(data.message || "I'm sorry, something went wrong on our side. Please try again."), { status: response.status, data });
  return data;
}
function closeStream() { state.stream?.close(); state.stream = null; }
/**
 * Step 39: the public demo keeps its data in the running server, so a restart clears every account. A visitor the server
 * no longer knows is signed in again by the page (a new account, as on a first visit) and taken to the gift home with one
 * line saying why, instead of being left at the sign-in form. One attempt at a time; if it fails, the sign-in form shows.
 */
let autoName = null, recovering = null;
function recoverSignIn() {
  recovering ??= (async () => {
    try {
      const response = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: autoName }) });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.user) { state.user = data.user; state.storyCards = {}; takeSeason(await fetch("/api/me").then(r => r.json())); }
    } catch { /* the sign-in form shows */ }
    state.playing = null; closeStream();
    renderNav();
    location.hash = "#/gifts";
    await route();
    if (state.user) toast("The demo was restarted, so earlier chats were cleared. You're signed in again and can start fresh.", { ms: 7000 });
  })().finally(() => { recovering = null; });
  return recovering;
}

// ---- product pictures (step 30): a picture from Walmart fades in over 200 ms when it has loaded, the first time it is
// shown in this visit; a redraw of the page shows it at once. Nothing hides a picture beforehand, so one whose load
// event is missed (or a script that fails) shows as before; only opacity moves.
const pictures = pictureMemory();
const PRODUCT_PICTURE = 'img[referrerpolicy="no-referrer"]:not(.wm-tile img):not(.thumbs img)';
document.addEventListener("load", event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.matches(PRODUCT_PICTURE)) return;
  if (!pictures.first(img.currentSrc || img.src) || reduceMotion()) return;
  img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: ease("enter") });
}, true);
// ---- dialogs (step 30): the side sheets and the calendar panel leave with a short exit when closed in place (close
// button, Escape, backdrop, a form inside); a page change still closes them at once. Opening one again while it is on
// its way out cancels the exit and shows it.
const dialogExit = dialog => dialog.classList.contains("cal-panel")
  ? { frames: [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.98)" }], ms: 120 }
  : { frames: [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(40px)" }], ms: 150 };
const ownAnimations = dialog => dialog.getAnimations({ subtree: true }).filter(a => a.effect?.target === dialog && !(a instanceof CSSAnimation));
let dialogExits = 0;
function closeDialogNow(dialog) {
  if (!dialog) return;
  delete dialog.dataset.closing;
  for (const a of ownAnimations(dialog)) a.cancel();
  if (dialog.open) dialog.close();
}
function closeDialog(dialog) {
  if (!dialog?.open || dialog.dataset.closing) return;
  if (reduceMotion()) return closeDialogNow(dialog);
  const { frames, ms } = dialogExit(dialog);
  const token = dialog.dataset.closing = String(++dialogExits);
  const out = dialog.animate(frames, { duration: ms, easing: ease("exit"), fill: "forwards" });
  dialog.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: ease("exit"), fill: "forwards", pseudoElement: "::backdrop" });
  // The timer is for a page whose animations are not being run (a tab in the background): the dialog still closes.
  // The token tells this exit from a later one, after the dialog was opened again in between.
  Promise.race([out.finished.catch(() => {}), new Promise(resolve => setTimeout(resolve, ms + 150))])
    .then(() => { if (dialog.dataset.closing === token) closeDialogNow(dialog); });
}
function openDialog(dialog) {
  if (dialog.dataset.closing) { delete dialog.dataset.closing; for (const a of ownAnimations(dialog)) a.cancel(); }
  if (!dialog.open) dialog.showModal();
}
// Escape closes a dialog with its exit too.
document.addEventListener("cancel", event => {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || reduceMotion()) return;
  event.preventDefault();
  closeDialog(dialog);
}, true);

// ------------------------------------------------------------------ toasts
let toastTimer = null;
/**
 * A short message at the bottom of the screen. With onCommit, the action runs when the toast ends unless Undo is pressed;
 * onUndo puts the page back. A new toast commits the one before it.
 */
let toastExit = null;
function toast(message, { onCommit = null, onUndo = null, ms = onCommit ? 3600 : 2600 } = {}) {
  const host = document.getElementById("toast");
  if (toastTimer) { clearTimeout(toastTimer.id); toastTimer.commit?.(); toastTimer = null; }
  // A toast on its way out, or still on screen, is replaced at once; the new one has its own entrance (step 30).
  toastExit?.cancel(); toastExit = null;
  const wasShown = !host.hidden;
  host.innerHTML = `<span>${esc(message)}</span>${onCommit ? '<button type="button" data-action="toast-undo">Undo</button>' : ""}`;
  if (wasShown) { host.hidden = true; void host.offsetWidth; }
  host.hidden = false;
  const done = () => {
    toastTimer = null;
    if (reduceMotion() || host.hidden) { host.hidden = true; return; }
    const out = toastExit = host.animate([{ opacity: 1, transform: "translateX(-50%)" }, { opacity: 0, transform: "translate(-50%, 4px)" }], { duration: 160, easing: ease("exit"), fill: "forwards" });
    out.finished.then(() => { if (toastExit === out) { host.hidden = true; out.cancel(); toastExit = null; } }, () => {});
  };
  toastTimer = { id: setTimeout(() => { done(); onCommit?.(); }, ms), commit: onCommit ? () => { done(); onCommit(); } : null, cancel: done, undo: onUndo };
}

// ------------------------------------------------------------------ themes
// One theme per occasion. Walmart blue stays on buttons and links; a theme changes the accent, the tint and the artwork.
const THEMES = {
  "everyday": { label: "Everyday", accent: "#0053e2", soft: "#eaf1ff", ink: "#001e60", tint: "#faf7f1", ribbon: "Top pick" },
  "birthday": { label: "Birthday", accent: "#d9612b", soft: "#fff0d2", ink: "#7a3410", tint: "#fffaf1", ribbon: "Birthday top pick" },
  "christmas": { label: "Christmas", accent: "#1f6b45", soft: "#e4f1e8", ink: "#14442c", tint: "#fbf8f1", ribbon: "Christmas top pick" },
  "valentines": { label: "Valentine's Day", accent: "#c2255c", soft: "#fde6ee", ink: "#7a1238", tint: "#fff8fa", ribbon: "Valentine's top pick" },
  "mothers-day": { label: "Mother's Day", accent: "#cf5a78", soft: "#eaf4e2", ink: "#7d2f45", tint: "#fffaf6", ribbon: "Top pick for Mom" },
  "fathers-day": { label: "Father's Day", accent: "#1e3a6e", soft: "#f0e7da", ink: "#1e3a6e", tint: "#faf7f2", ribbon: "Top pick for Dad" },
  "anniversary": { label: "Anniversary", accent: "#7b3f8c", soft: "#f6edd6", ink: "#4d2459", tint: "#fbf8f4", ribbon: "Anniversary top pick" },
  "wedding": { label: "Wedding", accent: "#5c7a5f", soft: "#f1f0e2", ink: "#34493a", tint: "#fbfaf4", ribbon: "Wedding top pick" },
  "graduation": { label: "Graduation", accent: "#12306b", soft: "#fbeec6", ink: "#12306b", tint: "#fbf9f1", ribbon: "Graduation top pick" },
  "thank-you": { label: "Thank you", accent: "#11807a", soft: "#fbf2dc", ink: "#0b4f4b", tint: "#fbfaf3", ribbon: "Top thank-you pick" },
  "just-because": { label: "Just because", accent: "#2a6fdb", soft: "#fff3cc", ink: "#0b3a8a", tint: "#fbf9f2", ribbon: "Top pick" }
};
const artFor = occasion => ({ "birthday": "birthday", "anniversary": "anniversary", "christmas": "christmas", "mother's day": "mothers-day", "father's day": "fathers-day",
  "valentine's day": "valentines", "graduation": "graduation", "wedding": "wedding", "thank you": "thank-you", "just because": "just-because" }[String(occasion ?? "").toLowerCase()] ?? null);

// The theme behind the page is drawn on two fixed layers (#theme-a, #theme-b), each with its own tint and artwork. One is
// current; a new theme is drawn on the other and, in a chat, spreads out over it in a circle from the occasion that was
// just chosen (step 14). Leaving a chat for another page cross-fades the two; a page change with its own transition
// (T1, T2, back, the wrap-up), a first load and reduced motion switch at once.
const themeArtUrl = key => (state.backgrounds[key] ?? []).includes(state.style) ? `assets/themes/${key}-${state.style}.jpg` : null;
let themeShown = null;      // "key|artwork" of the theme on screen (or on its way)
let themeFront = 0;         // which layer is current
let themeRun = null;        // a spread or cross-fade still moving: { done() } finishes it at once
let themeSeq = 0;           // bumped by every change, so a change waiting for its picture knows it was overtaken
let themeOrigin = null;     // { x, y, at }: the centre of the occasion control just chosen, taken before the page is redrawn
const themeLayers = () => [document.getElementById("theme-a"), document.getElementById("theme-b")];
const decoded = new Map();  // artwork url -> promise that resolves once it is loaded and decoded
function decodeArt(url) {
  if (!decoded.has(url)) {
    const image = new Image();
    image.src = url;
    decoded.set(url, image.decode().catch(() => { decoded.delete(url); }));
  }
  return decoded.get(url);
}
/** Ask for an occasion's artwork ahead of time (a hover or focus on its choice, or the chat's known occasion). */
const preloadTheme = occasion => { const url = themeArtUrl(artFor(occasion) ?? "everyday"); if (url) decodeArt(url); };
function setThemeColours(theme) {
  const root = document.documentElement;
  root.style.setProperty("--accent", theme.accent);
  root.style.setProperty("--accent-soft", theme.soft);
  root.style.setProperty("--accent-ink", theme.ink);
  root.style.setProperty("--tint", theme.tint);
}
function paintLayer(layer, theme, url, { showArt = true } = {}) {
  const art = layer.firstElementChild;
  layer.style.backgroundColor = theme.tint;
  art.style.backgroundImage = url && showArt ? `url("${url}")` : "none";
  for (const a of [...layer.getAnimations(), ...art.getAnimations()]) a.cancel();
  layer.style.clipPath = ""; layer.style.opacity = ""; art.style.opacity = "";
  delete layer.dataset.seq; delete layer.dataset.origin;
}
/** The centre of the spread: the occasion just chosen, else the button just pressed, else the middle at 40% height. */
function takeThemeOrigin() {
  const now = performance.now();
  const chosen = themeOrigin && now - themeOrigin.at < 15000 ? themeOrigin : null;
  themeOrigin = null;
  if (chosen) return chosen;
  if (lastPress && now - lastPress.at < 1500) return { x: lastPress.x, y: lastPress.y };
  return { x: innerWidth / 2, y: innerHeight * 0.4 };
}
/** Remember where the chosen occasion is on screen, before the answer redraws the page. */
function noteOccasionOrigin(scope) {
  const chip = scope?.querySelector('[data-field="occasion"] [data-choice][aria-pressed="true"]');
  if (!chip) return;
  const r = chip.getBoundingClientRect();
  themeOrigin = { x: r.left + r.width / 2, y: r.top + r.height / 2, at: performance.now() };
}

/**
 * Show an occasion's theme. redraw: the chat on screen is being redrawn (so a change there spreads). Returns the theme.
 */
function applyTheme(occasion, { redraw = false, fade = false } = {}) {
  const key = artFor(occasion) ?? "everyday", theme = THEMES[key], root = document.documentElement, url = themeArtUrl(key);
  root.dataset.theme = key;
  document.body.classList.toggle("has-art", Boolean(url));
  const signature = `${key}|${url}`;
  if (signature === themeShown) return theme;
  const first = themeShown == null;
  themeShown = signature;
  const seq = ++themeSeq;
  themeRun?.done();
  const moving = vtActive || coverBusy() || coverRouting;
  const leavingChat = !redraw && Boolean(app.querySelector(".chat-page"));
  const mode = first || moving || reduceMotion() ? "instant" : fade ? "fade" : redraw ? "spread" : leavingChat ? "fade" : "instant";
  const layers = themeLayers(), current = layers[themeFront], next = layers[1 - themeFront];
  if (mode === "instant") {
    themeOrigin = null;
    root.classList.remove("theme-shift", "theme-fade");
    paintLayer(current, theme, url);
    next.hidden = true; paintLayer(next, theme, null);
    setThemeColours(theme);
    return theme;
  }
  // Spread or cross-fade: the picture is loaded and decoded first. If that takes more than 500 ms the tint goes alone and
  // the picture fades in over it once it is ready, so it never pops in.
  const origin = mode === "spread" ? takeThemeOrigin() : null;
  const ready = url ? Promise.race([decodeArt(url).then(() => true), pause(500).then(() => false)]) : Promise.resolve(true);
  ready.then(inTime => {
    if (seq !== themeSeq) return;  // overtaken by a newer change, which has taken over
    paintLayer(next, theme, url, { showArt: inTime });
    next.dataset.seq = String(seq);
    next.hidden = false;
    next.classList.add("incoming");
    root.classList.remove("theme-shift", "theme-fade");
    root.classList.add(mode === "spread" ? "theme-shift" : "theme-fade");
    setThemeColours(theme);
    let anim;
    if (mode === "spread") {
      // Out to the farthest corner, so the whole circle's travel is on screen.
      const reach = Math.ceil(Math.hypot(Math.max(origin.x, innerWidth - origin.x), Math.max(origin.y, innerHeight - origin.y))) + 2;
      anim = next.animate({ clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${reach}px at ${origin.x}px ${origin.y}px)`] },
        { duration: 1000, easing: ease("door"), fill: "forwards" });
      next.dataset.origin = `${Math.round(origin.x)},${Math.round(origin.y)}`;
    } else anim = next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: ease("enter"), fill: "forwards" });
    if (url && !inTime) {
      const art = next.firstElementChild;
      decodeArt(url).then(() => {
        if (next.dataset.seq !== String(seq)) return;  // the layer has since been cleared or repainted
        art.style.backgroundImage = `url("${url}")`;
        art.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: ease("enter") });
      });
    }
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      if (themeRun?.seq === seq) themeRun = null;
      anim.cancel();  // the layer stays whole: no clip-path or opacity is left on it
      next.classList.remove("incoming");
      themeFront = 1 - themeFront;
      current.hidden = true;
      paintLayer(current, theme, null);
      root.classList.remove("theme-shift", "theme-fade");
    };
    themeRun = { seq, done };
    anim.finished.then(done, () => {});
  });
  return theme;
}
const currentTheme = () => THEMES[document.documentElement.dataset.theme] ?? THEMES.everyday;

localStorage.removeItem("gc-style");  // a choice saved when the header had a Warm/Minimal switch

function renderNav() {
  nav.innerHTML = state.user
    ? `<span class="who">Hi, ${esc(state.user.name)}</span><a href="#/gifts">My gifts</a><a href="#/calendar">Calendar</a><a href="#/qa">QA</a><a href="#/me">My data</a><button type="button" data-action="signout">Sign out</button>`
    : "";
}

// ------------------------------------------------------------ Walmart home
// The entry point, laid out like Walmart.com's home page: header, department links, promo tiles and product
// shelves. The one addition is the WalCART banner (and the Gifting link), which lead into the concierge.
// Tiles and shelves show live Walmart products and link to Walmart.com.
const ICON = {
  person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 4 5 5.500 5 10a5 5 0 0 1-10 0c0-2 1-3.500 2-4.500 0 2 1 3 2 3 0-3 0-5.500 1-8.500z"/></svg>',
  tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.500" cy="8.500" r="1.500"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.500"/><path d="M16 16l5 5"/></svg>',
  cart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h3l2.500 11h9.500l2-8H7"/><circle cx="10" cy="19" r="1.500"/><circle cx="17" cy="19" r="1.500"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.500-7-10a4 4 0 0 1 7-2.500A4 4 0 0 1 19 10c0 5.500-7 10-7 10z"/></svg>',
  // The composer's buttons (step 20): line icons in place of emoji.
  mic: '<svg class="mic-idle" viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21M8.500 21h7"/></svg>',
  micStop: '<svg class="mic-stop" viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.500"/></svg>',
  form: '<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M8.500 10h7M8.500 13.500h7M8.500 17h4"/></svg>',
  camera: '<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" aria-hidden="true"><path d="M3 8.500A1.500 1.500 0 0 1 4.500 7h3l1.500-2.500h6L16.500 7h3A1.500 1.500 0 0 1 21 8.500V18a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 18z"/><circle cx="12" cy="13" r="3.500"/></svg>'
};
const BANNER_POINTS = [
  ['<svg class="wm-art" viewBox="0 0 48 48" fill="none" stroke="#0053e2" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><circle cx="24" cy="13" r="9"/><path d="M6 44v-4a18 18 0 0 1 36 0v4"/></svg>', "Personalized<br>Picks"],
  ['<svg class="wm-art" viewBox="0 0 48 48" aria-hidden="true"><path fill="#ffc220" d="M25 2C29 17 40 18 40 31A16 16 0 0 1 8 31C8 21 15 17 17 9C19 15 22 18 23 21C27 15 28 9 25 2Z"/><path fill="#fff3b0" d="M24 25C29 31 31 34 31 38A7 7 0 0 1 17 38C17 33 21 30 24 25Z"/></svg>', "Trending<br>&amp; Popular"],
  ['<svg class="wm-art" viewBox="0 0 48 48" fill="none" stroke="#0053e2" stroke-width="2.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 26 26 4h17v17L21 43Z"/><circle cx="34" cy="13" r="3"/></svg>', "Fits<br>Your Budget"]
].map(([icon, text]) => `<span>${icon}<strong>${text}</strong></span>`).join("");
const WM_LINKS = [["Rollbacks & More", "rollback deals"], ["Pharmacy", "pharmacy"], ["Holiday Shop", "holiday"], ["Get it Fast", "same day delivery"], null,
  ["Toys", "toys"], ["New Arrivals", "new arrivals"], ["Trending", "trending"], ["Meals Made Easy", "easy meals"], ["Only at Walmart", "only at walmart"], ["Credit Card", "walmart credit card"], ["Walmart+", "walmart plus"]];
const wmSearch = q => `https://www.walmart.com/search?q=${encodeURIComponent(q)}`;
const stars = rating => { const full = Math.round(rating); return "★".repeat(full) + "☆".repeat(5 - full); };

function landingHtml(home) {
  const tiles = home?.tiles ?? [], shelves = home?.shelves ?? [];
  return `
    <div class="wm">
      <header class="wm-top">
        <a class="wm-logo" href="#/" aria-label="Walmart home">${SPARK}</a>
        <a class="wm-how" href="https://www.walmart.com" target="_blank" rel="noreferrer"><span class="wm-how-icon">${SPARK}</span><span><strong>Pickup or delivery?</strong><small>Choose how you want your items</small></span></a>
        <form class="wm-search" id="wm-search" role="search"><input type="search" id="wm-q" placeholder="Search everything at Walmart online and in store" aria-label="Search Walmart.com"><button type="submit" aria-label="Search">${ICON.search}</button></form>
        <a class="wm-link" href="https://www.walmart.com" target="_blank" rel="noreferrer">${ICON.heart}<span><small>Reorder</small><strong>My Items</strong></span></a>
        <a class="wm-link" href="#/gifts">${ICON.person}<span><small>${state.user ? "Hi," : "Sign In"}</small><strong>${state.user ? esc(state.user.name) : "Account"}</strong></span></a>
        <a class="wm-link cart" href="https://www.walmart.com/cart" target="_blank" rel="noreferrer">${ICON.cart}<span><strong>$0.00</strong></span></a>
      </header>
      <nav class="wm-cats" aria-label="Departments">
        <a class="wm-cat strong" href="https://www.walmart.com/all-departments" target="_blank" rel="noreferrer">Departments</a>
        <a class="wm-cat strong" href="https://www.walmart.com" target="_blank" rel="noreferrer">Services</a>
        <span class="wm-sep" aria-hidden="true"></span>
        ${WM_LINKS.map(link => link ? `<a class="wm-cat" href="${wmSearch(link[1])}" target="_blank" rel="noreferrer">${esc(link[0])}</a>`
          : `<a class="wm-cat gifting" href="#/gifts">${SPARK}Gifting</a>`).join("")}
      </nav>
      <main class="wm-body">
        <section class="wm-tiles" aria-label="Featured">
          ${(tiles.length ? tiles : Array.from({ length: 4 }, () => null)).map((t, i) => !t ? `<div class="wm-tile t${i} loading"></div>` : `
          ${t.qr ? `<a class="wm-tile t${i} qr" href="${esc(t.url)}" target="_blank" rel="noreferrer" aria-label="${esc(t.title)}: ${esc(t.cta)}">
            <span class="wm-qr-words"><span class="wm-kicker">${esc(t.kicker)}</span><strong>${esc(t.title)}</strong><span class="wm-qr-url">${esc(t.cta)}</span></span>
            <img class="wm-qr" src="${esc(t.qr)}" alt="QR code for ${esc(t.cta)}"></a>` : `
          <a class="wm-tile t${i} ${t.promo ? "promo" : ""}" href="${esc(t.url)}" target="_blank" rel="noreferrer">
            <span class="wm-kicker">${esc(t.kicker)}</span><strong>${esc(t.title)}</strong>
            ${t.promo ? `<span class="wm-join">${esc(t.cta)}</span><span class="wm-plus" aria-hidden="true">${SPARK}<b>W+</b></span>` : `<u>${esc(t.cta)}</u>`}
            ${t.image ? `<img src="${esc(t.image)}" alt="" referrerpolicy="no-referrer">` : ""}</a>`}`).join("")}
        </section>

        <a class="wm-banner" href="#/gifts" aria-label="WalCART AI Gift Concierge: find the perfect gift now">
          <img class="wm-banner-ribbon" src="assets/home/banner-ribbon.webp" alt="">
          <span class="wm-banner-left">
            <span class="wm-banner-brand">${SPARK}<span><strong>WalCART</strong><em>AI Gift Concierge<i aria-hidden="true"> &#10022;</i></em><b aria-hidden="true"></b></span></span>
            <img class="wm-banner-gift" src="assets/home/banner-gift-box.webp" alt="">
          </span>
          <span class="wm-banner-copy">
            <span class="wm-banner-title">Stuck on a <mark>gift idea?</mark></span>
            <span class="wm-banner-sub">Find the perfect gift for anyone, in minutes.</span>
            <span class="wm-banner-points">${BANNER_POINTS}</span>
          </span>
          <span class="wm-banner-right">
            <span class="wm-banner-cta"><span>Find the Perfect</span><span>Gift Now <span aria-hidden="true">&rarr;</span></span></span>
            <img class="wm-banner-bow" src="assets/home/banner-bow.webp" alt="">
          </span>
        </a>

        ${shelves.map(shelf => `
        <section class="wm-shelf">
          <div class="wm-shelf-head"><div><h2>${esc(shelf.title)}</h2><p>${esc(shelf.note)}</p></div><a href="${esc(shelf.url)}" target="_blank" rel="noreferrer">View all</a></div>
          <div class="wm-row">${shelf.products.map(p => `
            <a class="wm-card" href="${esc(p.url)}" target="_blank" rel="noreferrer">
              <span class="wm-heart" aria-hidden="true">${ICON.heart}</span>
              <span class="wm-card-pic"><img src="${esc(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>
              <span class="wm-add">+ Add</span>
              <span class="wm-price ${p.wasPrice ? "now" : ""}">${p.wasPrice ? "Now " : ""}${money(p.price)}${p.wasPrice ? `<del>${money(p.wasPrice)}</del>` : ""}</span>
              <span class="wm-name">${esc(p.name)}</span>
              ${p.rating ? `<span class="wm-stars"><b>${stars(p.rating)}</b> ${p.reviews != null ? Number(p.reviews).toLocaleString("en-US") : ""}</span>` : ""}
            </a>`).join("")}</div>
        </section>`).join("")}
        ${home && !shelves.length ? `<p class="muted small">Product shelves appear here when the Walmart API is connected.</p>` : ""}
      </main>
      <footer class="wm-foot">
        <div class="wm-feedback"><span>We'd love to hear what you think!</span><a href="#/gifts">Try the Gift Concierge</a></div>
        <div class="wm-foot-links">${["All Departments", "Store Directory", "Careers", "Our Company", "Sell on Walmart.com", "Help", "Recalls", "Accessibility", "Privacy Notice", "Terms of Use"]
          .map(name => `<a href="https://www.walmart.com" target="_blank" rel="noreferrer">${name}</a>`).join("")}</div>
        <div class="wm-foot-note">Student prototype by team WalCART. Not an official Walmart site. Products, prices and pictures come from Walmart.com through the Walmart Affiliate API and link back to Walmart.com.</div>
      </footer>
    </div>`;
}

async function renderLanding() {
  app.innerHTML = landingHtml(state.home);
  markShown();
  if (state.home) return;
  try { state.home = await api("/api/home"); } catch { state.home = { tiles: [], shelves: [] }; }
  if (document.body.classList.contains("landing")) {
    app.innerHTML = landingHtml(state.home);
    // Step 30: the real tiles take the shimmering ones' place with a 200 ms fade (only this first time).
    if (!reduceMotion()) app.querySelectorAll(".wm-tiles .wm-tile:not(.loading)").forEach(el => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: ease("enter") }));
  }
}

// ---------------------------------------------------------------- sign in
function renderSignIn(error = "") {
  app.innerHTML = `
    <section class="signin panel">
      ${SPARK}
      <h1>Find a gift they'll love</h1>
      <p class="lede" style="margin-inline:auto">Tell the concierge about them in a short chat. It searches Walmart and brings back a short list with its reasons.</p>
      <form id="signin-form">
        <label class="field-block">Your name or email
          <input type="text" id="identifier" autocomplete="username" required minlength="2" maxlength="120" placeholder="Maya or maya@example.com">
          <span class="hint">${state.publicMode ? "This is a public demo. Use any name, and please don't enter real personal details." : "Demo sign-in with no password. It keeps your gift chats and preference cards together."}</span>
        </label>
        ${error ? `<p class="error">${esc(error)}</p>` : ""}
        <button class="btn" type="submit">Continue</button>
      </form>
    </section>`;
  markShown();
  document.getElementById("identifier").focus();
}

// ------------------------------------------------------------------- home
// Recipient cards and demo-story cards share one face. Its picture and ink (light or dark lettering) come from
// the style list the server reads from web/assets/cards/recipient-styles.json.
// A story's card design comes from its demo block (research/stories.json); these are only a fallback.
const STORY_STYLES = { maya: "movie-space", michael: "cute-bear", david: "metal" };
const storyStyle = st => st?.demo?.cardStyle ?? STORY_STYLES[st?.id] ?? "metal";
const METAL = { key: "metal", label: "Metal", group: "Classic", ink: "light", picture: true };
const cardStyle = key => state.cardStyles.find(s => s.key === key) ?? state.cardStyles.find(s => s.key === "metal") ?? METAL;
// Only a picture that exists is asked for; until it arrives the card is a plain colour that suits its ink.
const styleArt = s => s.picture ? ` style="background-image:url('assets/cards/recipient-${esc(s.key)}.jpg')"` : "";

// data-face names the card, so a chat opened from it can carry the face to its header and back (see route()).
function cardFace({ style, label, name, lines = [], href = null, large = false, face = null, cls: extra = "", attrs = "" }) {
  const s = cardStyle(style), cls = `metal-card ink-${s.ink}${large ? " large" : ""}${extra ? ` ${extra}` : ""}`, data = (face ? ` data-face="${esc(face)}"` : "") + attrs;
  const inner = `
    <div class="metal-top">${SPARK}<span class="label">${esc(label)}</span></div>
    <div class="metal-foot"><div class="metal-name">${esc(name)}</div>${lines.filter(Boolean).map(line => `<div class="metal-meta">${esc(line)}</div>`).join("")}</div>`;
  return href ? `<a class="${cls}" href="${href}" draggable="false"${data}${styleArt(s)}>${inner}</a>` : `<div class="${cls}"${data}${styleArt(s)}>${inner}</div>`;
}
const giftsGiven = r => r.gifts?.length ? `${r.gifts.length} gift${r.gifts.length > 1 ? "s" : ""} given` : null;
/** "For Jordan · Partner · 22": the line under a story's card name, saying whose card it is. */
const storyFor = r => [`For ${r.name}`, r.relationship, r.age != null ? `${r.age}` : null].filter(Boolean).join(" · ");
/**
 * A recipient's card. A story's card is named for the story ("Maya's story") with whom it is for underneath; the
 * recipient's own name stays everywhere else. The face key is the same however the card is drawn, so a chat's header
 * chip can fly to and from it.
 */
function recipientCard(r, { large = false, link = true, face = true, attrs = "", cls = "" } = {}) {
  const lines = r.story ? [storyFor(r), giftsGiven(r)] : [[r.relationship, r.age != null ? `${r.age}` : null, giftsGiven(r)].filter(Boolean).join(" · ")];
  return cardFace({ style: r.cardStyle, label: "Preference card", name: r.story ? `${r.story.shopper}'s story` : r.name, lines, href: link ? `#/r/${r.id}` : null, large,
    face: face ? `recipient:${r.id}` : null, attrs, cls });
}
/** Where a story's card was deleted: a card that cannot be opened, until the story is played again and makes it. */
const storyPlaceholder = st => cardFace({ style: storyStyle(st), label: "Preference card", name: `${st.shopper}'s story`, cls: "placeholder",
  lines: [st.demo?.recipientName ? `For ${st.demo.recipientName}` : null, "Play the story to make this card"], face: `story:${st.id}` });
/** Each story's saved card ({ id, cardStyle }), kept from the last list of cards, so a playing story can show its face. */
function rememberStoryCards(recipients) {
  state.storyCards = {};
  for (const r of recipients) if (r.story && r.hasCard) state.storyCards[r.story.id] = { id: r.id, cardStyle: r.cardStyle };
}
/** The card face a chat belongs to: its recipient's saved card (a story's own card too), else its story's. Shown small in the chat header. */
function chatFace(answers, recipient) {
  if (recipient?.hasCard) return { key: `recipient:${recipient.id}`, style: recipient.cardStyle };
  const story = state.stories.find(st => st.id === answers?.story_id);
  if (!story) return null;
  const card = recipient ? null : state.storyCards[story.id];
  return card ? { key: `recipient:${card.id}`, style: card.cardStyle } : { key: `story:${story.id}`, style: storyStyle(story) };
}
const chatChip = face => {
  if (!face) return "";
  const s = cardStyle(face.style);
  return `<span class="chat-chip ink-${s.ink}" data-chip="${esc(face.key)}"${styleArt(s)} aria-hidden="true">${SPARK}</span>`;
};

const CHEVRON = dir => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${dir < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg>`;
const recentOpen = () => localStorage.getItem("gc-recent-open") !== "0";
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';

/** Recent gift chats: a row fades out at once; the chat is only deleted when the toast ends without Undo. */
function deleteRecent(row) {
  const box = document.getElementById("recent-chats"), id = row.dataset.session;
  const recount = () => {
    const left = box.querySelectorAll("li:not([data-pending])").length;
    box.querySelector(".count").textContent = `(${left})`;
    // An empty list keeps its heading and says so.
    box.querySelector(".recent-empty").hidden = left > 0;
    box.querySelector(".session-list").hidden = left === 0;
  };
  const restore = () => { clearTimeout(hide); delete row.dataset.pending; row.hidden = false; requestAnimationFrame(() => row.classList.remove("removing")); recount(); };
  const next = row.nextElementSibling ?? row.previousElementSibling;
  row.dataset.pending = "1";
  row.classList.add("removing");
  const hide = setTimeout(() => { row.hidden = true; }, 300);
  recount();
  next?.querySelector("a")?.focus({ preventScroll: true });
  toast("Gift chat deleted.", {
    onCommit: () => api(`/api/sessions/${id}`, { method: "DELETE" }).then(() => row.remove()).catch(error => { restore(); toast(error.message); }),
    onUndo: restore
  });
}

/** One row of Recent gift chats. A story chat names whose story it is; one the account started with is marked Demo. */
function recentRow(s) {
  const who = s.story ? `${s.story.shopper}'s story` : s.recipientName || "New gift chat";
  const what = s.story ? s.story.label : s.occasion;
  const label = `${who}${what ? `, ${what}` : ""}`;
  return `<li data-session="${s.id}"><a href="#/s/${s.id}"><span>${s.demo ? '<span class="demo-tag">Demo</span> ' : ""}<strong>${esc(who)}</strong>${what ? ` · ${esc(what)}` : ""}${s.budget ? ` · up to ${shortMoney(s.budget)}` : ""}${s.status === "intake" ? ' · <span class="muted">not finished</span>' : ""}</span>
    <span class="muted small">${esc(fmtDate(s.createdAt))}</span></a>
    ${s.story ? `<button type="button" class="row-replay" data-action="story-replay" data-session="${s.id}" data-story="${esc(s.story.id)}" data-own="${s.ownContent ? 1 : 0}" aria-label="Replay ${esc(s.story.shopper)}'s story">Replay</button>` : ""}
    <button type="button" class="row-delete" data-action="recent-delete" aria-label="Delete the gift chat ${esc(label)}">${TRASH}</button></li>`;
}

async function renderHome() {
  app.innerHTML = `<p class="muted loading-line">Loading…</p>`;  // shows only when loading takes over 300 ms (step 30)
  const [{ recipients }, { sessions }, me] = await Promise.all([api("/api/recipients"), api("/api/sessions"), api("/api/me")]);
  rememberStoryCards(recipients);
  // The season may have moved on since the page was opened.
  const before = seasonOccasion();
  takeSeason(me);
  if (seasonOccasion() !== before) reseason();
  // The shopper's own cards, then each story's card (or, if it was deleted, a placeholder) with its Play button.
  const own = recipients.filter(r => !r.story);
  const playLink = st => `<a class="btn ghost small" href="#/new?story=${encodeURIComponent(st.id)}" draggable="false">Play ${esc(st.shopper)}'s story</a>`;
  const storyItem = st => {
    const card = recipients.find(r => r.story?.id === st.id);
    return `<div class="rail-item">${card ? recipientCard(card) : storyPlaceholder(st)}${playLink(st)}</div>`;
  };
  app.innerHTML = `
    <div class="page">
    ${backButton()}
    <p class="eyebrow">Gift Concierge</p>
    <h1>Who are we shopping for today?</h1>
    ${seasonNoteHtml()}
    <p class="home-start"><a class="btn start-chat" href="#/new">Start a new gift chat</a></p>
    <div class="rail">
      <button type="button" class="rail-arrow prev" data-action="rail" data-dir="-1" aria-label="Show earlier cards" hidden>${CHEVRON(-1)}</button>
      <div class="card-rail home-grid" id="card-rail" role="region" aria-label="Recipients and demo stories" tabindex="0">
        ${own.map(r => `<div class="rail-item">${recipientCard(r)}<a class="btn small" href="#/new?recipient=${r.id}" draggable="false">Find a gift for ${esc(r.name)}</a></div>`).join("")}
        ${state.stories.map(storyItem).join("")}
      </div>
      <button type="button" class="rail-arrow next" data-action="rail" data-dir="1" aria-label="Show more cards" hidden>${CHEVRON(1)}</button>
    </div>
    <details class="recent" id="recent-chats" ${recentOpen() ? "open" : ""}>
      <summary><h2>Recent gift chats <span class="count">(${sessions.length})</span></h2><span class="chev" aria-hidden="true"></span></summary>
      <p class="recent-empty muted" ${sessions.length ? "hidden" : ""}>No gift chats yet. Start one above, or play a story.</p>
      <ul class="session-list scrolling" tabindex="0" aria-label="Recent gift chats" ${sessions.length ? "" : "hidden"}>${sessions.map(recentRow).join("")}</ul>
    </details>
    ${state.agent ? "" : `<p class="notice warm small" style="margin-top:28px">The assistant is offline (no Claude API key on this server), so questions follow a script, picks are rule-based and chat changes are limited.</p>`}
    </div>`;
  setupRail(document.getElementById("card-rail"));
  markShown();
}

/** The card rail: arrows appear when cards are cut off at either end, and a mouse can drag it sideways. Touch scrolls natively. */
function setupRail(rail) {
  const wrap = rail.parentElement, prev = wrap.querySelector(".prev"), next = wrap.querySelector(".next");
  const update = () => {
    prev.hidden = rail.scrollLeft <= 2;
    next.hidden = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 2;
  };
  rail.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(rail);
  update();
  let drag = null;
  rail.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" && event.button === 0) drag = { id: event.pointerId, x: event.clientX, left: rail.scrollLeft, moved: false };
  });
  rail.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) <= 6) return;  // a small wobble is still a click
    if (!drag.moved) { drag.moved = true; rail.setPointerCapture(drag.id); rail.classList.add("dragging"); }
    rail.scrollLeft = drag.left - dx;
  });
  const end = () => {
    if (drag?.moved) {
      rail.classList.remove("dragging");
      // Releasing after a drag still sends a click; swallow that one so the card under the pointer does not open.
      rail.dataset.dragged = "1";
      setTimeout(() => delete rail.dataset.dragged, 0);
    }
    drag = null;
  };
  rail.addEventListener("pointerup", end);
  rail.addEventListener("pointercancel", end);
  rail.addEventListener("click", event => { if (rail.dataset.dragged) { event.preventDefault(); event.stopPropagation(); } }, true);
  rail.addEventListener("dragstart", event => event.preventDefault());
}

// ------------------------------------------------------------ demo story
// A story plays itself: the questionnaire is acted out with the real controls (each answer picked, then sent), then the
// chat takes over. With prepared data the results come back at once and their search is replayed in a few seconds.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let routeSeq = 0;  // bumped on every page change, so a story that is still playing knows to stop
let storySkip = false;

/** Replay a story chat: it plays again from the first question and the new chat takes this one's place. */
function replayStory(sessionId, storyId, ownContent) {
  const story = state.stories.find(st => st.id === storyId);
  if (!story) return;
  if (ownContent && !confirm(`Replaying starts ${story.shopper}'s story again and replaces this chat.`)) return;
  // Into the history in place of where it was started, so Back never returns to the chat being replaced.
  const target = `#/new?story=${encodeURIComponent(storyId)}&replaces=${sessionId}`;
  if (location.hash.startsWith("#/s/")) { history.replaceState(null, "", target); visited[visited.length - 1] = target; route(); }
  else location.hash = target;
}

async function playStory(storyId, { replaces = null } = {}) {
  const story = state.stories.find(st => st.id === storyId);
  if (!story) throw Object.assign(new Error("I'm sorry, I couldn't find that story. Please pick another from the home page."), { status: 404 });
  const seq = routeSeq, left = () => seq !== routeSeq;
  const theme = applyTheme(story.occasion);
  const script = await api(`/api/stories/${encodeURIComponent(story.id)}/script`);
  if (left()) return;
  storySkip = reduceMotion();
  state.playing = { story: story.id, seq };
  app.innerHTML = `
    <div class="chat-page">
      <header class="chat-head">
        <div class="chat-title">${chatChip(chatFace({ story_id: story.id }))}<div>${backButton()}<p class="eyebrow">${esc(theme.label)} gift · ${esc(story.shopper)}'s story, shopping on ${esc(fmtDate(story.day, "long"))}</p>
          <h1>${esc(story.shopper)}'s story</h1></div></div>
        <div class="row"><button type="button" class="btn ghost small" data-action="story-restart">Replay</button><button type="button" class="btn ghost small" data-action="story-skip">Skip</button><a class="btn ghost small" href="#/gifts">All gift chats</a></div>
      </header>
      <div class="brief-bar"></div>
      <div class="thread" id="thread"></div>
      <div id="thread-end"></div>
      <div class="composer-wrap">
        <form id="story-form" class="composer">
          <textarea id="story-input" rows="1" readonly aria-label="${esc(story.shopper)}'s message"></textarea>
          <button class="btn send" type="submit" disabled aria-label="Send">Send</button>
        </form>
        <p class="composer-note muted">Playing ${esc(story.shopper)}'s story.</p>
      </div>
    </div>`;
  markShown();
  const thread = document.getElementById("thread"), input = document.getElementById("story-input");
  const stopped = () => left() || storySkip;
  // The first question is acted out once the page has finished coming in.
  await pageEntered();
  if (left()) return;
  const toEnd = () => document.getElementById("thread-end")?.scrollIntoView({ block: "end", behavior: stopped() ? "auto" : "smooth" });
  for (const step of script.steps) {
    if (!stopped()) await actStep(step, thread, input, stopped, toEnd);
    if (left()) return;
    // Answered: the question keeps its words, the controls go, and the shopper's answer appears.
    thread.querySelector(".demo-live")?.remove();
    input.value = ""; autoGrow(input);
    thread.insertAdjacentHTML("beforeend", bubble("assistant", `<p>${esc(step.text)}</p>`) + bubble("user", `<p>${esc(step.bubble)}</p>`));
    toEnd();
    // A short rest on the answer before the next question comes.
    if (!stopped()) await pause(STORY_HOLD.sent);
    if (left()) return;
  }
  thread.insertAdjacentHTML("beforeend", bubble("assistant", `<p>${esc(script.closing)}</p>`));
  toEnd();
  if (!storySkip) await pause(300);
  if (left()) return;
  const created = await api("/api/sessions", { method: "POST", body: { story: story.id, ...(replaces ? { replaces: Number(replaces) } : {}) } });
  if (left()) return;
  history.replaceState(null, "", `#/s/${created.id}`); visited[visited.length - 1] = location.hash;
  state.session = null;
  state.playing = { story: story.id, seq, sessionId: created.id };
  if (!created.prepared) { state.playing = null; return loadSession(created.id); }
  const { session } = await api(`/api/sessions/${created.id}`);
  if (left()) return;
  adoptSession(session);
  // A quick replay of what the recorded run searched for, so the shopper sees the work behind the picks.
  const replay = storySkip ? [] : created.replay ?? [];
  if (replay.length) {
    state.session = { ...session, recommendations: null, running: true };
    state.progress = [];
    renderSessionView();
    for (const event of replay) {
      await pause(Math.min(380, 2400 / replay.length));
      if (left()) return;
      state.progress.push(event);
      const slot = document.getElementById("progress-slot");
      if (slot) slot.innerHTML = progressHtml();
      document.getElementById("thread-end")?.scrollIntoView({ block: "end" });
    }
    await pause(300);
    if (left()) return;
    state.session = session; state.progress = [];
  }
  state.enterResults = true;
  renderSessionView({ scroll: "results" });
  state.enterResults = false;
  await finishStory(story, left);
}

/**
 * The story's second half (step 10): it chooses the top bundle (or top single gift), finishes the prepared card with
 * the story's picture, From line and made-up address, saves it, presses Send by email and closes with the wrap-up.
 * No Claude: the words, picture and lines come from the prepared data and the story's demo block. Skip (or reduced
 * motion) gets to the same end at once; leaving or Replay stops it like the first half.
 */
async function finishStory(story, left) {
  const demo = story.demo, s = state.session;
  if (!demo || !s?.recommendations) { state.playing = null; return; }
  const quick = () => storySkip || left();
  const beat = async ms => { if (!quick()) await pause(ms); return left(); };
  const typeInto = async (el, text) => {
    el.classList.add("demo-tap");
    el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true }));
    for (let i = 1; i <= text.length && !quick(); i++) { el.value = text.slice(0, i); el.dispatchEvent(new Event("input", { bubbles: true })); await pause(35); }
    el.value = text; el.dispatchEvent(new Event("input", { bubbles: true }));
    el.classList.remove("demo-tap");
  };
  const show = async el => { if (el && !quick()) { el.scrollIntoView({ behavior: "smooth", block: "center" }); await pause(450); } };
  const press = async el => { if (el && !quick()) await tap(el); };
  // 1. A moment to take in both sides, then the top bundle (or gift) is pressed.
  if (await beat(1600)) return;
  const rec = s.recommendations, single = demo.choose === "single" && rec.topPick;
  // Step 38: on a phone only one side shows at a time; the story opens the side it chooses from.
  if (onPhone() && doorShown(state.door) !== (single ? "single" : "bundle")) { changeDoors(() => { state.door = single ? "single" : "bundle"; }); if (await beat(500)) return; }
  const button = single ? document.querySelector('#results-live .side-single .top-choice [data-action="choose"]')
    : document.querySelector('#results-live .side-bundle .top-choice [data-action="choose-bundle"][data-bundle="0"]');
  await show(button); if (left()) return;
  await press(button); if (left()) return;
  await chooseGift(single ? { itemId: rec.topPick.product.id } : { bundleIndex: 0 }, { scripted: true, scroll: quick() ? false : "greeting-panel" });
  if (left() || !state.greeting) return;
  // 2. The card appears with the prepared words. A rest on the chosen gift first; then the story's picture is picked if
  // it is not already the one shown.
  if (await beat(STORY_HOLD.chosen)) return;
  if (demo.card.picture && state.greeting.card !== demo.card.picture && cardByKey(demo.card.picture)) {
    // Step 36: the picture is brought into view in its strip (at once when skipping or with reduced motion), then tapped.
    const art = document.querySelector(`#greeting-panel [data-card="${CSS.escape(demo.card.picture)}"]`);
    if (art) {
      const smooth = !quick() && !reduceMotion();
      if (!quick()) art.closest(".strip").scrollIntoView({ behavior: smooth ? "smooth" : "instant", block: "nearest" });
      stripReveal(art, smooth ? "smooth" : "instant");
      if (!quick()) { if (smooth) await stripSettled(art.closest(".strip-track")); await pause(400); await tap(art); }
    }
    if (left()) return;
    state.greeting.card = demo.card.picture;
    renderSessionView({ scroll: false });
  }
  const from = document.getElementById("greeting-from");
  await show(from); if (left()) return;
  await typeInto(from, demo.card.from); if (left()) return;
  // 3. The address.
  const to = document.getElementById("greeting-to");
  await show(to); if (left()) return;
  await typeInto(to, demo.card.to); if (left()) return;
  if (await beat(STORY_HOLD.cardDone)) return;
  // 4. Send (step 19): the card is saved, the button shows Sent, the story's preference card is confirmed (step 13), the
  // concierge's closing line comes in 500 ms after Sent, and the ending's doors start 2200 ms after Sent.
  const send = document.getElementById("greeting-send");
  await show(send); if (left()) return;
  const recipientId = state.session?.recipient?.id ?? s.recipient?.id;
  const sessionId = s.id, name = demo.recipientName || rawName();
  await sendCard({ story: {
    quick, left,
    beforeClosing: async () => {
      const card = recipientId ? await api(`/api/recipients/${recipientId}/confirm`, { method: "POST" }).then(r => r.recipient).catch(() => null) : null;
      if (card) state.storyCards[story.id] = { id: card.id, cardStyle: card.cardStyle };
      return card;
    },
    ending: ({ card, instant }) => {
      state.playing = null;
      closeBoxList({ focus: false, instant: true });  // the wrap closes over the page: the box's list goes first
      const header = document.querySelector(".chat-head .row");
      if (header) header.innerHTML = headerButtons(story, state.session);
      wrapUp({
        title: `${esc(story.shopper)}'s gift is ready`,
        // The card face above the title opens the preference card (under the closed wrap, like Back to gifts).
        face: card ? recipientCard(card, { face: false, cls: "wrap-face", attrs: ` data-wrap="card" aria-label="Open ${esc(name)}'s preference card"` }) : "",
        line: card ? `Gift chosen and card sent. Both are saved on ${esc(name)}'s preference card.` : `Gift chosen and the card is sent to ${esc(name)}.`,
        note: "Story demo: no real email was sent.",
        instant: instant || storySkip || reduceMotion(),
        actions: {
          card: () => { app.classList.add("pre-enter"); coverRouting = true; return go(`#/r/${card.id}`).finally(() => { coverRouting = false; }); },
          replay: () => {
            pendingCoverDrop = true;
            lastPress = { x: innerWidth / 2, y: innerHeight / 2, face: null, at: performance.now() };  // the replay opens from the middle
            replayStory(sessionId, story.id, false);
            setTimeout(() => { if (pendingCoverDrop) { pendingCoverDrop = false; dropCover(); } }, 3000);  // never left behind the doors
          },
          chat: () => focusHeading(),
          back: () => { app.classList.add("pre-enter"); coverRouting = true; return go("#/gifts").finally(() => { coverRouting = false; }); },
          enter: delay => enterPage(delay)
        }
      });
    }
  } });
  if (state.playing?.sessionId === sessionId) state.playing = null;
}

/** The Send button turns into a disabled "Sent" with a tick, and a line under it says where it went. */
function showSent(button, line, { instant = false } = {}) {
  if (!button) return;
  button.disabled = true;
  button.setAttribute("aria-disabled", "true");
  button.classList.add("sent");
  button.innerHTML = `${SENT_TICK}Sent`;
  const row = button.closest(".send-row") ?? button.parentElement;
  row.querySelector(".sent-line")?.remove();
  button.insertAdjacentHTML("afterend", `<p class="sent-line small" role="status">${esc(line)}</p>`);
  if (instant || reduceMotion()) return;
  const fade = el => el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: ease("enter") });
  fade(button); fade(button.nextElementSibling);
}

/**
 * Send (steps 19 and 23, TT-8), in a chat and in a story: save the card (a failure stops here). A made-up address (the
 * stories) sends nothing and goes straight on. With Gmail connected the card is emailed from it ("Sending…"). Then Sent,
 * 500 ms later the concierge's closing line, and the ending with its doors moving 2200 ms after Sent. Anything else (not
 * connected, not set up here, the day's limit, a failure) is one plain line under the button and nothing is sent; for
 * "connect first" the send waits through Google's consent page and carries on by itself when the shopper is back.
 * A malformed address only warns. story: { tap, quick, left, beforeClosing, ending }.
 */
let sendingCard = false;
async function sendCard({ story = null } = {}) {
  const s = state.session, button = document.getElementById("greeting-send"), input = document.getElementById("greeting-to");
  if (!s || !button || sendingCard) return;
  const to = input?.value.trim() ?? "";
  if (to && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) return toast(SEND_STATUS.INVALID);
  sendingCard = true;
  try {
    try { await saveGreeting({ quiet: true }); } catch (error) { toast(error.message); return; }
    if (story?.left?.() || state.session?.id !== s.id) return;
    const example = Boolean(to) && isExampleAddress(to);
    if (example || story) return await finishSent({ story, s, to, example, button });
    showSendStatus(null);
    // Step 37: with no address, the default recipient (the server decides; the page sends no address).
    if (!to && !defaultTo()) { showSendStatus("NO_ADDRESS"); input?.focus(); return; }
    if (!state.mail?.available) return showSendStatus("MAIL_OFF");
    if (!state.mail.connected && !state.mail.defaultEmail) return showSendStatus("NOT_CONNECTED");
    const outcome = await emailCard(s, to, button);
    if (state.session?.id !== s.id) return;
    if (outcome.ok) return await finishSent({ s, to, emailed: true, toDefault: Boolean(outcome.toDefault), session: outcome.session, button });
    showSendStatus(outcome.code);
  } finally { sendingCard = false; }
}

/** Email the card from the connected Gmail (step 23): the card drawn here as a JPEG, the words from the saved card. */
async function emailCard(s, to, button) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.innerHTML = `<span class="spinner" aria-hidden="true"></span>Sending…`;
  let outcome;
  try {
    const canvas = await renderCard();
    const image = canvas.toDataURL("image/jpeg", 0.9);
    const response = await fetch(`/api/sessions/${s.id}/send-card`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(to ? { to, image } : { image }) });
    const body = await response.json().catch(() => ({}));
    if (body.mail) state.mail = body.mail;
    outcome = response.ok && body.ok ? body : { code: body.code ?? "FAILED" };
  } catch { outcome = { code: "FAILED" }; }
  button.removeAttribute("aria-busy");
  if (!outcome.ok) { button.disabled = false; button.textContent = state.greeting?.sentAt || state.greeting?.sentBefore ? "Send again" : "Send"; }
  return outcome;
}

// What happened, as one line under Send (TT-8). Nothing was sent in any of these cases.
const SEND_STATUS = {
  NO_ADDRESS: "Enter the email address to send the card to.",
  NOT_CONNECTED: "Connect your Gmail to send this card.",
  MAIL_OFF: "I'm sorry, email isn't set up on this server yet, so nothing was sent. You can copy or download the card instead.",
  FAILED: "I'm sorry, the email didn't go through on our side, so nothing was sent. Please try again in a moment.",
  LIMIT: "I'm sorry, today's email limit has been reached. Please try again tomorrow.",
  RECONNECT: "I'm sorry, your Gmail connection has expired. Connect again and the card will go.",
  INVALID: "I'm sorry, that email address doesn't look quite right. Please check it once more.",
  NOT_SAVED: "I'm sorry, the card needs saving before it can be sent. Press Save, then Send.",
  // Step 27: the prototype's own mailbox.
  DEFAULT_FAILED: "I'm sorry, our mailbox couldn't send this just now. You can send it from your own Gmail instead.",
  DEFAULT_LIMIT: "I'm sorry, you've sent today's cards from our mailbox. You can send this one from your own Gmail, or try again tomorrow.",
  DEFAULT_SITE_LIMIT: "I'm sorry, our mailbox has sent all it can for today. You can send this one from your own Gmail, or try again tomorrow."
};
const CONNECT_CODES = new Set(["RECONNECT", "NOT_CONNECTED", "DEFAULT_FAILED", "DEFAULT_LIMIT", "DEFAULT_SITE_LIMIT"]);
const SEND_HINT = () => (state.mail?.available && state.mail.connected ? "We email the card from your Gmail to this address once. It is not saved."
  : defaultTo() ? `Leave this empty to send the card to ${defaultTo()}, the team's demo inbox. An address you type is used once and not saved.` : "Used once to send this card. It is not saved.");
/** Step 37 (O-3): the default recipient, when the prototype's mailbox sends for this shopper in the public demo. */
const defaultTo = () => (state.mail?.available && !state.mail.connected && state.mail.defaultEmail && state.mail.defaultTo ? state.mail.defaultTo : null);
/** One status line under Send (null clears it); "connect first" outcomes carry a Connect Gmail button that resumes the send. */
function showSendStatus(code) {
  const line = document.getElementById("send-status");
  if (!line) return;
  if (!code) { line.hidden = true; line.innerHTML = ""; return; }
  if (code === "RECONNECT" || code === "NOT_CONNECTED") {
    state.mail = { ...state.mail, connected: false, email: null };
    refreshMailLines();
  }
  const connect = CONNECT_CODES.has(code);
  line.innerHTML = `<span>${esc(SEND_STATUS[code] ?? SEND_STATUS.FAILED)}</span>${connect ? ` <button type="button" class="btn ghost small" data-action="mail-connect-send">Connect Gmail</button>` : ""}`;
  line.hidden = false;
}

/** Connect Gmail (step 23): one line, the same in the card panel and on My data. Nothing when the server has no Google client. */
/** In the card panel, with the prototype's mailbox to send from (step 27), the line under Send says so instead. */
function mailLineHtml({ panel = false } = {}) {
  const m = state.mail;
  if (!m?.available) return "";
  if (panel && !m.connected && m.defaultEmail) return "";
  if (m.connected) return `<p class="mail-line small">Sending from <strong>${esc(m.email ?? "your Gmail")}</strong> · <button type="button" class="linkish" data-action="mail-disconnect">Disconnect</button></p>`;
  return `<p class="mail-line small">Send cards from your own Gmail. <button type="button" class="btn ghost small" data-action="mail-connect">Connect Gmail</button></p>`;
}
/** Under Send (step 27): cards go from the prototype's mailbox unless the shopper connects their own. */
function defaultSenderHtml() {
  const m = state.mail;
  if (!m?.available || m.connected || !m.defaultEmail) return "";
  return `<p class="default-sender small">Sent from <strong>${esc(m.defaultEmail)}</strong>, this prototype's mailbox. <button type="button" class="linkish" data-action="mail-connect">Use my own Gmail</button></p>`;
}
/** The mail lines on the page (card panel and My data) after the connection changed. */
function refreshMailLines() {
  const form = document.getElementById("greeting-email");
  if (form) {
    const slot = form.querySelector(".mail-slot"), under = form.querySelector(".default-slot"), hint = form.querySelector(".send-hint");
    if (slot) slot.innerHTML = mailLineHtml({ panel: true });
    if (under) under.innerHTML = defaultSenderHtml();
    if (hint) hint.textContent = SEND_HINT();
  }
  document.querySelectorAll(".mail-line").forEach(el => { if (!el.closest(".mail-slot")) el.outerHTML = mailLineHtml(); });
}
// A send waiting on Google's consent page (TT-8): this browser tab only, this chat only, ten minutes at most.
const PENDING_SEND = "gc-pending-send";
/** Off to Google's own consent page, in this tab; it comes back to the page it left. The card is saved first. */
async function connectGmail({ thenSend = false } = {}) {
  if (state.greeting && document.getElementById("greeting-input")) await saveGreeting({ quiet: true }).catch(() => {});
  if (thenSend && state.session) {
    sessionStorage.setItem(PENDING_SEND, JSON.stringify({ sessionId: state.session.id, to: document.getElementById("greeting-to")?.value.trim() ?? "", at: Date.now() }));
  }
  location.href = `/api/mail/google/start?return=${encodeURIComponent(location.hash || "#/me")}`;
}
/** Back from Google: a send that was waiting for this chat goes on by itself, with its address back in place. */
async function resumePendingSend(connected) {
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING_SEND) ?? "null"); } catch { pending = null; }
  sessionStorage.removeItem(PENDING_SEND);
  if (!pending || !connected || Date.now() - pending.at > 10 * 60 * 1000) return;  // cancelled consent: nothing is sent
  if (location.hash !== `#/s/${pending.sessionId}`) return;
  for (let i = 0; i < 100 && !(document.getElementById("greeting-send") && String(state.session?.id) === String(pending.sessionId)); i++) await pause(100);
  const input = document.getElementById("greeting-to");
  if (!input || String(state.session?.id) !== String(pending.sessionId)) return;
  input.value = pending.to;
  document.getElementById("greeting-panel")?.scrollIntoView({ block: "center", behavior: reduceMotion() ? "instant" : "smooth" });
  await sendCard();
}
async function disconnectGmail() {
  const { mail } = await api("/api/mail/disconnect", { method: "POST" });
  state.mail = mail;
  refreshMailLines();
  toast("Gmail disconnected.");
}

/** Sent, the closing line 500 ms later, the ending 2200 ms after Sent (step 19's timing). */
async function finishSent({ story = null, s, to, example = false, emailed = false, toDefault = false, session: sentSession = null, button }) {
  const quick = () => Boolean(story?.quick?.() || reduceMotion()), left = () => Boolean(story?.left?.()) || state.session?.id !== s.id;
  {
    const line = toDefault ? "Sent to the team's demo inbox." : to ? `Sent to ${to}` : "Sent";
    const target = document.getElementById("greeting-send") ?? button;
    if (story && !quick()) {
      target.classList.add("demo-tap");
      await pause(140); if (left()) return;
      showSent(target, line);
      setTimeout(() => target.classList.remove("demo-tap"), 90);
    } else showSent(target, line, { instant: quick() });
    const sentAt = performance.now();
    const card = story?.beforeClosing ? await story.beforeClosing() : null;  // a story's preference card, confirmed first
    if (left()) return;
    // Emailed from Gmail: the server already recorded it and answered with the chat (step 23).
    const session = sentSession ?? (await api(`/api/sessions/${s.id}/sent`, { method: "POST" })).session;
    if (left()) return;
    // The closing line, as a new message in the chat (the panel keeps its Sent state: no redraw).
    if (!quick()) await pause(Math.max(0, sentAt + 500 - performance.now()));
    if (left()) return;
    const closing = session.thread.findLast(m => m.ui?.kind === "closing");
    const prior = state.session.thread.some(m => m.ui?.kind === "closing");
    state.session = { ...session, recipient: card ?? session.recipient };
    if (state.greeting) { state.greeting.sentAt = session.greeting?.sentAt ?? state.greeting.sentAt; state.greeting.changedSinceSent = false; }
    if (closing && !prior) {
      const thread = document.getElementById("thread");
      thread?.insertAdjacentHTML("beforeend", bubble("assistant", `<p>${esc(closing.text)}</p>`).replace('class="msg ', `data-key="m${closing.id}" class="msg `));
      thread?.lastElementChild?.scrollIntoView({ block: "center", behavior: quick() ? "instant" : "smooth" });
    }
    // The ending: its doors start 500 ms after it is called, so 2200 ms after Sent.
    if (!quick()) await pause(Math.max(0, sentAt + 1700 - performance.now()));
    if (left()) return;
    (story?.ending ?? chatEnding)({ card, example, emailed, instant: quick() });
  }
}

/** The ending of an ordinary chat: its own title and line, Back to gifts first, See the chat; no Replay. */
function chatEnding({ example, emailed = false, instant }) {
  const s = state.session, r = s?.recipient, name = rawName() && !rawName().startsWith("My ") ? rawName() : "";
  const onCard = Boolean(r?.hasCard && name);
  // Step 26: a demo checkout says so, with its small print.
  const checked = Boolean(s?.box?.checkedOutAt ?? s?.choice?.checkedOutAt);
  const done = checked ? "Checked out (demo) and card sent." : "Gift chosen and card sent.";
  closeBoxList({ focus: false, instant: true });
  wrapUp({
    title: name ? `${esc(name)}'s gift is ready` : "Your gift is ready",
    face: onCard ? recipientCard(r, { face: false, cls: "wrap-face", attrs: ` data-wrap="card" aria-label="Open ${esc(name)}'s preference card"` }) : "",
    line: onCard ? `${done} Both are saved on ${esc(name)}'s preference card.` : done,
    note: `${emailed ? "Emailed from your Gmail. The address was not saved." : "That's a made-up example address, so nothing was sent."}${checked ? ` ${CHECKOUT_NOTE}` : ""}`,
    buttons: ["back", "chat"],
    instant: instant || reduceMotion(),
    actions: {
      card: () => { app.classList.add("pre-enter"); coverRouting = true; return go(`#/r/${r.id}`).finally(() => { coverRouting = false; }); },
      chat: () => focusHeading(),
      back: () => { app.classList.add("pre-enter"); coverRouting = true; return go("#/gifts").finally(() => { coverRouting = false; }); },
      enter: delay => enterPage(delay)
    }
  });
}

/** One question of a story: its controls appear, each answer is picked (highlighted, then pressed) and sent. */
async function actStep(step, thread, input, stopped, toEnd) {
  thread.insertAdjacentHTML("beforeend", bubble("assistant", `<p>${esc(step.text)}</p>
    <form class="ask demo-ask" data-controls aria-label="Questions">${step.fields.map(f => controlHtml(f, {})).join("")}
      <div class="ask-foot"><button class="btn small demo-send" type="button" tabindex="-1">Send answers</button></div></form>`, "wide demo-live"));
  const form = thread.querySelector(".demo-live form");
  syncControls(form);
  toEnd();
  const actions = demoActions(step, form);
  await pause(250);
  const gap = Math.max(90, Math.min(240, 750 / Math.max(actions.length, 1)));
  for (const act of actions) { if (stopped()) return; await act(); await pause(gap); }
  if (step.typed) {
    for (let i = 1; i <= step.typed.length; i++) {
      if (stopped()) return;
      input.value = step.typed.slice(0, i);
      if (input.scrollHeight > input.clientHeight) autoGrow(input);
      await pause(15);
    }
  }
  if (stopped()) return;
  // A moment on the finished answers before they are sent, so each part can be read.
  await pause(STORY_HOLD.answered);
  if (stopped()) return;
  await tap(form.querySelector(".demo-send"));
}
/** How long a story rests after each part (ms): the answers of a question picked, the answer sent, the gift chosen, the card finished. */
const STORY_HOLD = { answered: 700, sent: 550, chosen: 1500, cardDone: 900 };

/** Highlight a control for a moment, then press it as a person would. */
async function tap(el, press = false) {
  if (!el) return;
  el.classList.add("demo-tap");
  await pause(140);
  if (press) el.click();
  await pause(90);
  el.classList.remove("demo-tap");
}

/** The presses and keystrokes that give one step's answers, in the order a person would make them. */
function demoActions(step, form) {
  const out = [];
  const typeInto = (el, text) => async () => {
    el.classList.add("demo-tap");
    for (let i = 1; i <= text.length; i++) { el.value = text.slice(0, i); await pause(35); }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.classList.remove("demo-tap");
  };
  for (const f of step.fields) {
    const value = step.answers[f.id], field = form.querySelector(`[data-field="${f.id}"]`);
    if (value == null || !field) continue;
    const find = (selector, key, wanted) => [...field.querySelectorAll(selector)].find(el => el.dataset[key] === String(wanted));
    if (f.type === "single_select") out.push(() => tap(find("[data-choice]", "choice", value), true));
    else if (f.type === "hierarchical_multi_select") {
      for (const path of value) {
        out.push(async () => {
          const chip = find("[data-interest]", "interest", path), panel = chip?.closest("[data-panel]");
          if (panel?.hidden) await tap(find("[data-group]", "group", panel.dataset.panel), true);
          await tap(chip, true);
        });
      }
    } else if (f.type === "number") {
      const quick = find("[data-set]", "set", value);
      out.push(quick ? () => tap(quick, true) : typeInto(field.querySelector("[data-input]"), String(value)));
    } else if (f.type === "date_or_flexible") {
      const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(value) ?? [];
      if (!month) { out.push(() => tap(find("[data-date]", "date", value), true)); continue; }
      out.push(async () => { const el = field.querySelector("[data-month]"); await tap(el); el.value = String(Number(month)); });
      out.push(async () => { const el = field.querySelector("[data-day]"); await tap(el); el.value = String(Number(day)); });
    } else out.push(typeInto(field.querySelector("[data-input]"), String(value)));
  }
  return out;
}

// ------------------------------------------------- question controls (chat and form)
const rawName = () => state.session?.recipient?.name ?? state.session?.answers?.recipient_name ?? "";
// In the chat an unnamed recipient reads as "your partner"; on the greeting card as "partner".
const recipientName = () => { const name = rawName(); return name.startsWith("My ") ? `your ${name.slice(3)}` : name || "them"; };
const withName = text => String(text ?? "").replaceAll("{name}", recipientName());
function onCard(text) {
  const name = rawName(), body = String(text ?? "");
  if (name && !name.startsWith("My ")) return body.replaceAll("{name}", name);
  // No name was given: drop the greeting that needs one rather than print a placeholder.
  const out = body.replace(/^\s*(?:dear|hi|hey|hello)\s+\{name\}[,!]?\s*/i, "").replace(/^\s*\{name\}[,:]?\s*/, "").replace(/,?\s*\{name\}/g, "");
  return out.charAt(0).toUpperCase() + out.slice(1);
}
// Step 24: the words' place on a card, the same for the preview and the drawing (web/card-layout.js). Widths are measured
// with a canvas in the card's font, so the preview wraps exactly where the drawing does.
const measureCanvas = document.createElement("canvas").getContext("2d");
const measureCardText = (text, size) => { measureCanvas.font = cardFontFor(size); return measureCanvas.measureText(text).width; };
/** Where the words may start on a card (its picture ends above): from the card list, 0.64 when it has none. */
const cardTextTop = g => (cardByKey(g.card) ?? cardByKey(defaultCard(g.occasion)))?.textTop ?? CARD.defaultTextTop;
const layoutFor = (g, text, from) => cardTextLayout({ text, hasFrom: Boolean(String(from ?? "").trim()), textTop: cardTextTop(g), measure: measureCardText, stickers: Boolean(stickerByKey(g.sticker)) });
/** The From line's size and width (step 29): the same for the preview and the drawing; narrower beside stickers. */
const measureFromText = (text, size) => { measureCanvas.font = fromFontFor(size); return measureCanvas.measureText(text).width; };
const fromLayoutFor = (from, wordsSize, sticker) => fromLineLayout({ from, wordsSize, maxFraction: sticker ? sticker.fromWidth : CARD.textWidth, measure: measureFromText });
/** The preview's words: the layout's own lines, at its size and place, scaled to the preview (100cqw = 1080 drawing px). */
function previewTextStyle(layout) {
  return `top:${(layout.top / CARD.height) * 100}%;font-size:${(layout.size / CARD.width) * 100}cqw;line-height:${CARD.lineHeight}`;
}
/** The preview's From line: at the drawing's size, in the drawing's width, squeezed as the drawing squeezes it. */
function previewFromHtml(g, wordsSize) {
  const from = String(g.from ?? "").trim();
  if (!from) return { style: "", html: "" };
  const line = fromLayoutFor(from, wordsSize, stickerByKey(g.sticker));
  const side = ((CARD.width - line.maxWidth) / 2 / CARD.width) * 100;
  return { style: `left:${side}%;right:${side}%;font-size:${(line.size / CARD.width) * 100}cqw`,
    html: `<span style="transform:scaleX(${line.squeeze})">${esc(from)}</span>` };
}
function updatePreviewText() {
  const g = state.greeting, el = document.getElementById("greeting-text"), input = document.getElementById("greeting-input");
  if (!g || !el) return;
  const layout = layoutFor(g, input ? input.value : onCard(g.text), g.from);
  el.textContent = layout.lines.join("\n");
  el.style.cssText = previewTextStyle(layout);
  const fromEl = document.getElementById("greeting-from-line");
  if (fromEl) { const line = previewFromHtml(g, layout.size); fromEl.style.cssText = line.style; fromEl.innerHTML = line.html; }
}
const interestLeaf = path => path.split("/").pop();

/** One question as chips and inputs. The same controls are used in the chat bubble and in the full form. */
function controlHtml(f, answers = {}) {
  const v = answers[f.id];
  const label = `<span class="field-label">${esc(f.label)}${f.required ? "" : ' <span class="optional">optional</span>'}${f.private ? ' <span class="private" title="Kept on this server. Not shared with the AI model.">private</span>' : ""}</span>`;
  const showIf = f.showIf ? ` data-show-if="${esc(JSON.stringify(f.showIf))}"` : "";
  if (f.type === "single_select") {
    return `<div class="field" data-field="${f.id}" data-kind="single"${showIf}>${label}<div class="chips">${f.options.map(o =>
      `<button type="button" class="chip" data-choice="${esc(o)}" aria-pressed="${String(o) === String(v ?? "")}">${esc(f.id === "bundle_size" ? `${o} items` : o)}</button>`).join("")}</div></div>`;
  }
  if (f.type === "hierarchical_multi_select") {
    const picked = new Set(v ?? []);
    const groups = Object.entries(f.options);
    return `<div class="field" data-field="${f.id}" data-kind="interests">${label}
      <div class="chips">${groups.map(([group, kids]) => {
        const count = (picked.has(group) ? 1 : 0) + kids.filter(k => picked.has(`${group}/${k}`)).length;
        return kids.length
          ? `<button type="button" class="chip group ${count ? "has-picked" : ""}" data-group="${esc(group)}" aria-expanded="false">${esc(group)}</button>`
          : `<button type="button" class="chip" data-interest="${esc(group)}" aria-pressed="${picked.has(group)}">${esc(group)}</button>`;
      }).join("")}</div>
      ${groups.filter(([, kids]) => kids.length).map(([group, kids]) => `<div class="subchips" data-panel="${esc(group)}" hidden>
        <button type="button" class="chip" data-interest="${esc(group)}" aria-pressed="${picked.has(group)}">Anything ${esc(group.toLowerCase())}</button>
        ${kids.map(k => `<button type="button" class="chip" data-interest="${esc(`${group}/${k}`)}" aria-pressed="${picked.has(`${group}/${k}`)}">${esc(k)}</button>`).join("")}</div>`).join("")}
      <input type="text" data-custom maxlength="120" placeholder="Something else they're into" value="${esc(answers.custom_interest ?? "")}" aria-label="Another interest"></div>`;
  }
  if (f.type === "date_or_flexible") {
    const [, pickedMonth, pickedDay] = (/^\d{4}-(\d{2})-(\d{2})$/.exec(v ?? "") ?? []).map(Number);
    return `<div class="field" data-field="${f.id}" data-kind="date">${label}<div class="chips">
      ${Object.entries(f.suggestions ?? {}).map(([occasion, s]) => `<button type="button" class="chip" data-date="${esc(s.value)}" data-for-occasion="${esc(occasion)}" aria-pressed="${v === s.value}" hidden>${esc(s.label)}</button>`).join("")}
      <button type="button" class="chip" data-date="Flexible" aria-pressed="${v === "Flexible"}">I'm flexible</button>
      <span class="date-pick" data-min="${esc(f.min ?? "")}">
        <select data-month aria-label="Month"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="${i + 1}" ${pickedMonth === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
        <select data-day aria-label="Day"><option value="">Day</option>${Array.from({ length: 31 }, (_, i) => `<option ${pickedDay === i + 1 ? "selected" : ""}>${i + 1}</option>`).join("")}</select>
      </span></div></div>`;
  }
  if (f.type === "number") {
    return `<div class="field" data-field="${f.id}" data-kind="number">${label}<div class="chips">
      ${(f.quick ?? []).map(n => `<button type="button" class="chip" data-set="${n}" aria-pressed="${Number(v) === n}">$${n}</button>`).join("")}
      <label class="money"><span>$</span><input type="number" data-input min="1" step="1" inputmode="decimal" value="${esc(v ?? "")}" placeholder="Other" aria-label="${esc(f.label)} in dollars"></label></div></div>`;
  }
  if (f.type === "integer") {
    return `<div class="field" data-field="${f.id}" data-kind="number">${label}<input type="number" class="short" data-input min="0" max="120" step="1" inputmode="numeric" value="${esc(v ?? "")}" aria-label="${esc(f.label)}"></div>`;
  }
  const zip = f.id === "delivery_zip";
  const hint = { recipient_name: "Alex", exclusions: "no candles, nothing scented", preferences: "loves quiet weekends", delivery_zip: "94704" }[f.id] ?? "";
  return `<div class="field" data-field="${f.id}" data-kind="text"${showIf}>${label}<input type="text" data-input class="${zip ? "short" : ""}" maxlength="${zip ? 5 : 300}" ${zip ? 'inputmode="numeric" autocomplete="postal-code"' : ""} placeholder="${esc(hint)}" value="${esc(v ?? "")}" aria-label="${esc(f.label)}">
    ${f.private ? '<span class="hint">Stays on this server. It is not shared with the AI model.</span>' : ""}</div>`;
}

/** Read every visible control inside a container into an answers object. */
function readControls(scope) {
  const out = {};
  for (const el of scope.querySelectorAll("[data-field]")) {
    if (el.hidden) continue;
    const id = el.dataset.field, kind = el.dataset.kind;
    if (kind === "single") { const c = el.querySelector('[data-choice][aria-pressed="true"]'); if (c) out[id] = c.dataset.choice; }
    else if (kind === "interests") {
      const list = [...el.querySelectorAll('[data-interest][aria-pressed="true"]')].map(b => b.dataset.interest);
      if (list.length) out[id] = [...new Set(list)];
      const custom = el.querySelector("[data-custom]").value.trim();
      if (custom) out.custom_interest = custom;
    }
    else if (kind === "date") {
      const month = Number(el.querySelector("[data-month]").value), day = Number(el.querySelector("[data-day]").value);
      if (el.querySelector('[data-date="Flexible"][aria-pressed="true"]')) out[id] = "Flexible";
      else if (month && day) out[id] = nextDate(month, day, el.querySelector(".date-pick").dataset.min);
    }
    else { const value = el.querySelector("[data-input]").value.trim(); if (value) out[id] = kind === "number" ? Number(value) : value; }
  }
  return out;
}

/** Show or hide the controls that depend on another answer (bundle size, the holiday date suggestion). */
function syncControls(scope) {
  const known = { ...(state.session?.answers ?? {}), ...readControls(scope) };
  for (const el of scope.querySelectorAll("[data-show-if]")) {
    const rule = JSON.parse(el.dataset.showIf);
    el.hidden = Object.entries(rule).some(([key, wanted]) => String(known[key] ?? "") !== String(wanted));
  }
  for (const chip of scope.querySelectorAll("[data-for-occasion]")) chip.hidden = chip.dataset.forOccasion !== known.occasion;
}

// ------------------------------------------------------------------ chat
const PROGRESS_TEXT = {
  start: () => "Reading what you told me",
  search: e => `Searching Walmart: ${e.query}${e.maxPrice ? ` under ${shortMoney(e.maxPrice)}` : ""}`,
  found: e => `Found ${e.count} option${e.count === 1 ? "" : "s"} for ${e.query}`,
  details: e => `Taking a closer look at ${e.count} item${e.count === 1 ? "" : "s"}`,
  reviews: () => "Reading customer reviews",
  related: () => "Looking for things that go well together",
  trends: () => "Checking what's popular right now",
  momentum: e => `Checking interest in ${e.topics.join(", ")}`,
  brief: e => `Updating your brief: ${e.changes.join(", ")}`,
  card: () => "Updating the preference card",
  message: () => "Writing the card message",
  checking: () => "Checking prices, stock and timing",
  fallback: () => "Looking through best sellers for each interest",
  note: e => e.text
};

function progressHtml() {
  const lines = state.progress.filter(e => PROGRESS_TEXT[e.type]);
  if (!lines.length) return `<div class="typing" aria-label="Working"><i></i><i></i><i></i></div>`;
  return `<div class="progress" aria-live="polite">${lines.slice(-6).map((e, i, shown) => `
    <div class="progress-line ${i === shown.length - 1 ? "current" : ""}"><span class="dot"></span><span>${esc(PROGRESS_TEXT[e.type](e))}</span></div>
    ${e.type === "found" && e.thumbnails?.length ? `<div class="thumbs">${e.thumbnails.map(t => `<img src="${esc(t)}" alt="" loading="lazy" referrerpolicy="no-referrer">`).join("")}</div>` : ""}`).join("")}</div>`;
}

const bubble = (role, inner, extra = "") => `<div class="msg ${role} ${extra}">${role === "assistant" ? `<span class="avatar">${SPARK}</span>` : ""}<div class="bubble">${inner}</div></div>`;

function askHtml(item, active) {
  const text = `<p>${esc(withName(item.text))}</p>`;
  if (!active) return bubble("assistant", text);
  const fields = item.ui.fields ?? [];
  return bubble("assistant", `${text}
    <form class="ask" id="ask-form" data-controls>
      ${fields.map(f => controlHtml(f, {})).join("")}
      <div class="ask-foot"><button class="btn small" type="submit">Send answers</button><span class="muted small">${speechApi() ? "or type or speak your answer below" : "or type your answer below"}</span></div>
    </form>`, "wide");
}

function badges(p) {
  const out = [];
  out.push(p.soldByWalmart ? `<span class="tag good">Sold by Walmart</span>` : `<span class="tag plain">Sold by ${esc(p.seller || "a marketplace seller")}</span>`);
  if (p.inStores) out.push(`<span class="tag plain">In stores</span>`);
  if (p.twoDay) out.push(`<span class="tag plain">2-day shipping</span>`);
  for (const flag of p.flags ?? []) out.push(`<span class="tag deal">${esc({ clearance: "Clearance", rollback: "Rollback", deal: "Deal" }[flag] ?? flag)}</span>`);
  return out.join("");
}
/** The customer rating exactly as Walmart reports it: whole stars, the score to one decimal, the review count. */
function ratingHtml(p) {
  if (!p.rating) return `<span class="rating none">No ratings yet</span>`;
  const count = p.reviews != null ? Number(p.reviews).toLocaleString("en-US") : null;
  return `<span class="rating" role="img" aria-label="Rated ${Number(p.rating).toFixed(1)} out of 5${count ? ` from ${count} review${p.reviews === 1 ? "" : "s"}` : ""}"><b aria-hidden="true">${stars(p.rating)}</b> ${Number(p.rating).toFixed(1)}${count ? ` <span class="rating-count">(${count})</span>` : ""}</span>`;
}
/** "Average rating 4.6 across 3 items", counting only the items that have a rating. */
function averageRating(items) {
  const rated = items.filter(p => p.rating);
  if (!rated.length) return "";
  const avg = rated.reduce((sum, p) => sum + Number(p.rating), 0) / rated.length;
  return `<span class="rating avg">Average rating ${avg.toFixed(1)} across ${rated.length} item${rated.length === 1 ? "" : "s"}</span>`;
}
// Step 25: a pick that is a little over the budget (only ever from the rescue after an empty search) says so by its price.
const overFlag = entry => entry?.overBudget ? `<span class="over-budget">A little over budget</span>` : "";
const priceHtml = p => `<span class="price">${money(p.price)}${p.wasPrice ? `<del>${money(p.wasPrice)}</del>` : ""}</span>`;
// Step 17: Walmart-style tags at the top left of a product picture. "Top pick" (yellow) and "Trending" (navy, with a
// small rising arrow) share one row. Trending comes from the team's trend data (the server marks each product); its
// source sentence shows on hover or focus. Small pictures get the arrow alone, so the tag never hides the product.
const TREND_ICON = `<svg class="trend-arrow" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M1 9.5l3.5-3.5 2 2L11 3.5M7.6 3.5H11v3.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// The flag's sentence and source line (steps 17, 33, 35) are in trend-text.js, shared with the tests.
const trendFlag = (t, compact = false) => t ? `<span class="flag trend${compact ? " compact" : ""}" tabindex="0" title="${esc(trendSentence(t))}" data-tip="${esc(trendSentence(t))}">${TREND_ICON}${compact ? "" : "<span>Trending</span>"}<span class="sr">Trending. ${esc(trendSentence(t))}</span></span>` : "";
const picFlags = (p, top, compact) => (top || p.trending) ? `<span class="pic-flags">${top ? `<span class="flag top">${SPARK}${esc(top)}</span>` : ""}${trendFlag(p.trending, compact)}</span>` : "";
// On an earlier, read-only set the pictures and names are plain, since the details drawer only knows the latest set.
const picture = (p, cls = "", live = true, { top = null } = {}) => {
  const img = p.image || p.thumbnail ? `<img src="${esc(cls === "big" ? (p.image || p.thumbnail) : (p.thumbnail || p.image))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : "";
  const pic = live ? `<button type="button" class="pic ${cls}" data-action="details" data-item="${p.id}" aria-label="Details for ${esc(shortName(p.name))}">${img}</button>` : `<span class="pic ${cls}">${img}</span>`;
  return `<span class="pic-box ${cls}">${pic}${picFlags(p, top, cls === "row" || cls === "tiny")}</span>`;
};
const nameLink = (p, cls, live) => live ? `<button type="button" class="product-name as-link ${cls}" data-action="details" data-item="${p.id}">${esc(p.name)}</button>` : `<p class="product-name ${cls}">${esc(p.name)}</p>`;

function feedbackHtml(p) {
  const mine = new Set((state.session.feedback ?? []).filter(f => f.item_id === p.id).map(f => f.signal));
  const button = (signal, text) => `<button type="button" data-action="feedback" data-signal="${signal}" data-item="${p.id}" aria-pressed="${mine.has(signal)}">${text}</button>`;
  return `<div class="feedback" aria-label="Your reaction">${button("like", "Like")}${button("not_fit", "Not a fit")}${button("similar", "More like this")}${button("owns", "Already has it")}</div>`;
}
// Step 26: gifts go into the corner box several at a time; a second press takes one out again. A checked-out box is fixed.
const inBox = id => Boolean(state.session?.box?.items?.some(i => String(i.itemId) === String(id)));
const isChosen = id => inBox(id);
const boxFixedNow = () => Boolean(state.session?.box?.checkedOutAt);
/** Choose stays off while the list is still being written (step 22): "Finishing the list…". */
const chooseAttrs = chosen => (state.finishing || (state.partial && !state.session?.recommendations) ?'disabled title="Finishing the list…" data-finishing' : chosen ? "disabled" : "");
function chooseButton(p, primary) {
  return boxButton(p, `btn ${primary ? "yellow" : "ghost"} small`);
}
/** Add to gift box / In your box (pressed: a second press takes it out). */
function boxButton(p, cls) {
  const inside = inBox(p.id), fixed = boxFixedNow();
  return `<button type="button" class="${cls}${inside ? " in-box" : ""}" data-action="choose" data-item="${p.id}" aria-pressed="${inside}" ${chooseAttrs(fixed)}${inside && !fixed ? ` title="Press again to take it out of the box"` : ""}>${inside ? "In your box" : "Add to gift box"}</button>`;
}

const REFRESH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
/** A door's heading: its name and count open or close it; Refresh (latest set only) swaps the rest for a fresh set. */
function doorHead(side, title, count, live, refresh = live) {
  const busy = state.session.running || state.sending;
  return `<div class="door-head"><button type="button" class="door-toggle" data-action="door" data-side="${side}" ${live ? "" : "disabled"}><span class="door-title">${title}</span><span class="door-count">${count}</span></button>
    ${refresh ? `<button type="button" class="refresh-btn" data-action="refresh" data-side="${side}" ${busy ? "disabled" : ""} title="Keep the top choice and show a fresh set of the rest">${REFRESH_ICON}<span>Refresh</span></button>` : ""}</div>`;
}
const skeletonRows = n => Array.from({ length: n }, () => `<div class="alt-row sk-row" aria-hidden="true"><i class="sk sk-pic"></i><div class="alt-body"><i class="sk w80"></i><i class="sk w60"></i><i class="sk w40"></i></div></div>`).join("");

/**
 * Refresh one side without a chat turn: only that door's window changes. It shows placeholders, then the fresh list
 * fades in; the top choice and the other door stay as they are.
 */
async function refreshWindow(button) {
  const s = state.session;
  if (s.running || state.sending) return;
  const side = button.dataset.side === "bundle" ? "bundle" : "single";
  const door = button.closest(".door"), list = door.querySelector(".more-list"), before = list?.innerHTML;
  button.disabled = true;
  if (list) { list.innerHTML = skeletonRows(Math.max(2, Math.min(3, list.children.length))); list.closest(".more-window").scrollTop = 0; }
  const restore = () => { if (list) list.innerHTML = before; button.disabled = false; };
  let result;
  try { result = await api(`/api/sessions/${s.id}/refresh`, { method: "POST", body: { side } }); }
  catch (error) { restore(); return toast(error.message); }
  if (state.session !== s) return;
  if (!result.refreshed) { restore(); return toast("I'm sorry, that's everything I found for now. Tell me what to change and I'll search again."); }
  const rec = s.recommendations = result.recommendations;
  if (side === "bundle") for (const key of [...state.openBundles]) if (key.startsWith(`${rec.version}:`)) state.openBundles.delete(key);
  if (!list || !door.isConnected) return renderSessionView({ scroll: false });
  const full = door.classList.contains("full");
  list.innerHTML = side === "single" ? rec.alternatives.map(a => altRow(a, true, full)).join("") : rec.bundles.slice(1).map((b, i) => bundleCard(b, i + 1, true, rec.version)).join("");
  list.classList.remove("fresh"); void list.offsetWidth; list.classList.add("fresh");
  const n = side === "single" ? (rec.topPick ? 1 : 0) + rec.alternatives.length : rec.bundles.length;
  door.querySelector(".door-count").textContent = side === "single" ? `${n} pick${n === 1 ? "" : "s"}` : `${n} bundle${n === 1 ? "" : "s"}`;
  button.disabled = false;
}

/** The other options sit in a window of their own that scrolls inside the door, so the page stays short. */
const moreWindow = (label, rows) => rows ? `<div class="more-wrap"><div class="more-window" tabindex="0" role="region" aria-label="${label}"><div class="more-list">${rows}</div></div></div>` : "";

/** One other single gift as a compact row: picture, name, rating, price, interest, reason, buttons. */
function altRow(a, live, full) {
  const p = a.product;
  return `<article class="alt-row" data-pkey="alt:${p.id}">
    ${picture(p, "row", live)}
    <div class="alt-body">
      ${nameLink(p, "clamp2", live)}
      ${ratingHtml(p)}
      <div class="alt-line">${priceHtml(p)}${overFlag(a)}${a.matchedInterest ? `<span class="tag accent">${esc(a.matchedInterest)}</span>` : ""}</div>
      <p class="small clamp2">${esc(a.reason)}</p>
      ${live ? `<div class="actions">${chooseButton(p, false)}<button type="button" class="btn ghost small" data-action="details" data-item="${p.id}">Details</button></div>` : ""}
      ${live && full ? feedbackHtml(p) : ""}
    </div></article>`;
}

function singleDoor(rec, mode, live) {
  const top = rec.topPick, alts = rec.alternatives ?? [], theme = currentTheme(), n = (top ? 1 : 0) + alts.length;
  const head = doorHead("single", "Single gifts", `${n} pick${n === 1 ? "" : "s"}`, live, live && mode !== "slim");
  if (!top && rec.partial) return `<article class="door side-single ${mode}">${head}<div class="top-choice sk-top" aria-hidden="true"><i class="sk box"></i><i class="sk w80"></i><i class="sk w60"></i></div></article>`;
  if (!top) return `<article class="door side-single ${mode}">${head}<p class="muted small door-empty">I'm sorry, no single gift fit this time. Tell me what to change and I'll look again.</p></article>`;
  const p = top.product;
  if (mode === "slim") {
    return `<article class="door side-single slim">${head}<button type="button" class="slim-body" data-action="door" data-side="single" ${live ? "" : "disabled"}>
      <span class="ribbon">${SPARK} Top pick</span>${p.thumbnail ? `<img src="${esc(p.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
      <span class="clamp2">${esc(shortName(p.name))}</span><strong>${money(p.price)}</strong><span class="open-hint">Show single gifts</span></button></article>`;
  }
  // While the list is still being written (step 22) the places still to come show as placeholders.
  const more = moreWindow("More single gifts", alts.map(a => altRow(a, live, mode === "full")).join("") + (rec.partial ? skeletonRows(Math.max(0, 4 - alts.length)) : ""));
  if (mode === "half") {
    return `<article class="door side-single half">${head}
      <div class="top-choice" data-pkey="top:${p.id}">
        ${picture(p, "mid", live, { top: theme.ribbon })}
        <p class="headline">${esc(top.headline)}</p>
        <p class="product-name clamp2">${esc(p.name)}</p>
        ${ratingHtml(p)}
        <div class="row">${priceHtml(p)}${overFlag(top)}</div>
        <p class="reason clamp3">${esc(top.reason)}</p>
        ${live ? `<div class="actions">${chooseButton(p, true)}<button type="button" class="btn ghost small" data-action="details" data-item="${p.id}">Details</button></div>` : ""}
      </div>
      ${more}</article>`;
  }
  return `<article class="door side-single full">${head}
    <div class="hero top-choice" data-pkey="top:${p.id}">
      ${picture(p, "big", live, { top: theme.ribbon })}
      <div class="stack-s">
        <p class="headline">${esc(top.headline)}</p>
        <p class="product-name">${esc(p.name)}</p>
        ${ratingHtml(p)}
        <div class="row">${priceHtml(p)}${overFlag(top)}</div>
        <div class="row tags">${badges(p)}</div>
        <p class="reason">${esc(top.reason)}</p>
        <div class="actions">${chooseButton(p, true)}<button type="button" class="btn ghost small" data-action="details" data-item="${p.id}">Details</button>
          <a class="btn ghost small" href="${esc(p.url)}" target="_blank" rel="noreferrer">View at Walmart</a></div>
        ${feedbackHtml(p)}
      </div>
    </div>
    ${more}</article>`;
}

const cartLink = items => `https://affil.walmart.com/cart/addToCart?items=${items.map(p => p.id).join(",")}`;
// A bundle is in the box when every one of its items is (step 26).
const bundleChosen = bundle => bundle.items.length > 0 && bundle.items.every(p => inBox(p.id));
const bundleRows = (bundle, live) => `<ul class="bundle-rows">${bundle.items.map(p => `<li>
  ${picture({ ...p, trending: null }, "tiny", live)}<div class="bundle-row-text">${live ? `<button type="button" class="as-link clamp2" data-action="details" data-item="${p.id}">${esc(p.name)}</button>` : `<span class="clamp2">${esc(p.name)}</span>`}${p.trending ? `<span class="row-flags">${trendFlag(p.trending)}</span>` : ""}${ratingHtml(p)}</div><strong>${money(p.price)}</strong></li>`).join("")}</ul>`;
const bundleThumbs = (items, cls = "") => `<div class="bundle-thumbs ${cls} n${Math.min(items.length, 4)}">${items.slice(0, 4).map(p => `<span>${p.thumbnail ? `<img src="${esc(p.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}${p.trending ? `<i class="thumb-trend" role="img" title="Trending" aria-label="Trending">${TREND_ICON}</i>` : ""}</span>`).join("")}</div>`;

/** The top bundle in full, with every item, its rating and price. */
function bundleDetail(bundle, index, budget, live) {
  const chosen = bundleChosen(bundle);
  return `<div class="bundle featured top-choice" data-pkey="b0:${bundle.items.map(p => p.id).join(",")}">
    <span class="ribbon">${SPARK} Top bundle</span>
    <h3>${esc(bundle.title)}</h3>
    <p class="reason">${esc(bundle.reason)}</p>
    ${bundleRows(bundle, live)}
    <div class="row spread small"><strong>${money(bundle.total)} of ${shortMoney(budget)}</strong><span class="muted">${bundle.items.length} items, sold separately</span></div>
    <div class="budget-bar"><i style="width:${Math.min(100, (bundle.total / budget) * 100)}%"></i></div>
    ${averageRating(bundle.items)}
    <div class="actions">${live ? `<button type="button" class="btn yellow small" data-action="choose-bundle" data-bundle="${index}" ${chooseAttrs(chosen || boxFixedNow())}>${chosen ? "In your box" : "Choose this bundle"}</button>` : ""}
      <a class="btn ghost small" href="${esc(cartLink(bundle.items))}" target="_blank" rel="noreferrer">Add all to cart at Walmart</a></div>
  </div>`;
}

/** Another bundle in the window: a compact card whose items open in place. */
function bundleCard(bundle, index, live, version) {
  const chosen = bundleChosen(bundle), key = `${version}:${index}`, open = state.openBundles.has(key);
  return `<article class="bundle-card" data-pkey="b:${bundle.items.map(p => p.id).join(",")}">
    <h4>${esc(bundle.title)}</h4>
    ${bundleThumbs(bundle.items, "small")}
    <p class="small"><strong>${bundle.items.length} items · ${money(bundle.total)} together</strong></p>
    ${averageRating(bundle.items)}
    <p class="small clamp2">${esc(bundle.reason)}</p>
    <div class="actions">${live ? `<button type="button" class="btn ghost small" data-action="choose-bundle" data-bundle="${index}" ${chooseAttrs(chosen || boxFixedNow())}>${chosen ? "In your box" : "Choose this bundle"}</button>` : ""}
      <button type="button" class="btn ghost small" data-action="bundle-inside" data-key="${key}" aria-expanded="${open}">${open ? "Hide items" : "See what's inside"}</button></div>
    <div class="bundle-inside" ${open ? "" : "hidden"}>${bundleRows(bundle, live)}</div>
  </article>`;
}

function bundleDoor(rec, mode, live) {
  const bundles = rec.bundles ?? [], top = bundles[0], budget = state.session.answers.budget;
  const head = doorHead("bundle", "Bundles", `${bundles.length} bundle${bundles.length === 1 ? "" : "s"}`, live, live && mode !== "slim");
  if (!top && rec.partial) return `<article class="door side-bundle ${mode}">${head}<div class="top-choice sk-top" aria-hidden="true"><i class="sk w40"></i><i class="sk box"></i><i class="sk w80"></i><i class="sk w60"></i></div></article>`;
  if (!top) return `<article class="door side-bundle ${mode}">${head}<p class="muted small door-empty">I'm sorry, I couldn't put a bundle together within ${shortMoney(budget)} this time. The single gifts may suit, or tell me what to change.</p></article>`;
  if (mode === "slim") {
    return `<article class="door side-bundle slim">${head}<button type="button" class="slim-body" data-action="door" data-side="bundle" ${live ? "" : "disabled"}>
      <span class="ribbon">${SPARK} Top bundle</span>${bundleThumbs(top.items)}
      <span class="clamp2">${esc(top.title)}</span><strong>${money(top.total)}</strong><span class="open-hint">Show bundles</span></button></article>`;
  }
  const more = moreWindow("More bundles", bundles.slice(1).map((b, i) => bundleCard(b, i + 1, live, rec.version)).join("") + (rec.partial ? skeletonRows(Math.max(0, 2 - (bundles.length - 1))) : ""));
  if (mode === "half") {
    return `<article class="door side-bundle half">${head}
      <div class="top-choice" data-pkey="b0:${top.items.map(p => p.id).join(",")}">
        <span class="ribbon">${SPARK} Top bundle</span>
        <button type="button" class="thumbs-button" data-action="door" data-side="bundle" ${live ? "" : "disabled"} aria-label="Open bundles">${bundleThumbs(top.items)}</button>
        <p class="headline">${esc(top.title)}</p>
        <p class="product-name">${top.items.length} items · ${money(top.total)} together</p>
        ${averageRating(top.items)}
        <p class="reason clamp3">${esc(top.reason)}</p>
        ${live ? `<div class="actions"><button type="button" class="btn yellow small" data-action="choose-bundle" data-bundle="0" ${chooseAttrs(bundleChosen(top) || boxFixedNow())}>${bundleChosen(top) ? "In your box" : "Choose this bundle"}</button><button type="button" class="btn ghost small" data-action="door" data-side="bundle">See what's inside</button></div>` : ""}
      </div>
      ${more}</article>`;
  }
  return `<article class="door side-bundle full">${head}
    ${bundleDetail(top, 0, budget, live)}
    ${more}</article>`;
}


function deliveryHtml(d) {
  if (!d?.text) return "";
  return `<p class="delivery"><span class="delivery-icon" aria-hidden="true">&#128666;</span><span>${esc(d.text)}${d.store ? ` Nearest Walmart: <strong>${esc(d.store.name)}</strong>, ${esc([d.store.address, d.store.city].filter(Boolean).join(", "))}.` : ""} <span class="muted">${esc(d.disclaimer ?? "")}</span></span></p>`;
}

function resultsHtml(rec, live) {
  if (!rec) return "";
  const door = live ? doorShown(state.door) : "both";
  const mode = side => door === "both" ? "half" : door === side ? "full" : "slim";
  const tab = (side, label) => `<button type="button" data-action="door" data-side="${side}" aria-pressed="${door === side}">${label}</button>`;
  // While a new request is being worked on, the current set stays in view, dimmed and out of reach.
  // A list still being written (step 22) is live: Details open, Choose waits.
  const updating = live && !rec.partial && (state.session.running || state.sending);
  return `<section class="results${updating ? " updating" : ""}${live && state.enterResults ? " entering" : ""}" data-open="${door}" ${live ? 'id="results-live"' : ""}${updating ? ' inert aria-busy="true"' : ""}>
    ${rec.prepared ? `<p class="prepared-note">Prepared demo data. Prices recorded ${esc(fmtDate(rec.prepared.recordedAt, "long"))}.</p>` : ""}
    ${rec.source === "rules" ? `<p class="notice warm small">${[rec.topPick, ...(rec.alternatives ?? [])].some(a => a?.overBudget)
      ? "These are rule-based picks: best sellers close to what they enjoy. A few are a little over your budget, and each one is marked."
      : "These are rule-based picks: best sellers for each interest within your budget."} Connect the assistant for picks with fuller reasoning.</p>` : ""}
    ${rec.changeNote && rec.version > 1 ? `<p class="notice"><strong>Updated.</strong> ${esc(rec.changeNote)}</p>` : ""}
    ${deliveryHtml(rec.delivery)}
    ${live ? `<div class="door-tabs" role="group" aria-label="Show">${tab("single", "Single gifts")}${tab("both", "Side by side")}${tab("bundle", "Bundles")}</div>` : ""}
    <div class="doors">${singleDoor(rec, mode("single"), live)}${bundleDoor(rec, mode("bundle"), live)}</div>
    ${rec.partial ? `<p class="more-coming muted small">More picks on the way… Choose opens when the list is finished.</p>` : ""}
    ${live && rec.followUp ? `<div class="follow-up"><p><strong>${esc(rec.followUp.question)}</strong></p><div class="chips">${rec.followUp.options.map(o => `<button type="button" class="chip" data-action="quick" data-text="${esc(o)}">${esc(o)}</button>`).join("")}</div></div>` : ""}
  </section>`;
}

const skeletonHtml = () => `<section class="results skeleton" aria-hidden="true"><div class="doors"><article class="door half"><i class="sk w40"></i><i class="sk box"></i><i class="sk w80"></i><i class="sk w60"></i></article>
  <article class="door half"><i class="sk w40"></i><i class="sk box"></i><i class="sk w80"></i><i class="sk w60"></i></article></div></section>`;

// Three ready-made wordings for each occasion. The pictures come from web/assets/cards/greeting-cards.json.
const WORDING_LABELS = ["Heartfelt", "Short and sweet", "Playful"];
const CARD_WORDING = {
  "birthday": ["Happy birthday, {name}! I saw this and thought of you right away. I hope it makes your day a little brighter, and that the year ahead is your best one yet.",
    "Happy birthday, {name}! Thinking of you today.", "Happy birthday, {name}! You're not getting older, you're becoming a classic. Enjoy every minute of today."],
  "christmas": ["Merry Christmas, {name}! I picked this with you in mind. Wishing you a warm, happy holiday and a wonderful year to come.",
    "Merry Christmas, {name}! With love.", "Merry Christmas, {name}! Santa was busy, so I handled this one myself. I hope you love it."],
  "valentines": ["Happy Valentine's Day, {name}. This made me think of you, like most things do. Thank you for making every day better.",
    "Happy Valentine's Day, {name}. All my love.", "Happy Valentine's Day, {name}! I like you even more than I like snacks, and you know how much that is."],
  "mothers-day": ["Happy Mother's Day, {name}. Thank you for everything you do, seen and unseen. I hope this brings you a quiet moment that is just for you.",
    "Happy Mother's Day, {name}. I love you.", "Happy Mother's Day, {name}! Thank you for putting up with me all these years. This is a small down payment on what I owe you."],
  "fathers-day": ["Happy Father's Day, {name}. Thank you for always being there and for everything you taught me. I hope you enjoy this.",
    "Happy Father's Day, {name}. Thank you for everything.", "Happy Father's Day, {name}! Your jokes are terrible and I would not change a single one."],
  "anniversary": ["Happy anniversary, {name}. Every year with you is my favorite one. Here's to us, and to many more.",
    "Happy anniversary, {name}. Here's to us.", "Happy anniversary, {name}! Still my favorite person to do nothing with."],
  "wedding": ["Congratulations, {name}! Wishing you both a lifetime of love, laughter and happiness. I'm so glad to celebrate with you.",
    "Congratulations, {name}! So happy for you both.", "Congratulations, {name}! May your love be long and your arguments about the thermostat be short."],
  "graduation": ["Congratulations, {name}! You worked so hard for this and you earned every bit of it. I can't wait to see what comes next.",
    "Congratulations, {name}! So proud of you.", "Congratulations, {name}! The tassel was worth the hassle. Go get some sleep, then go change the world."],
  "thank-you": ["Thank you, {name}. What you did meant more to me than I can say. This is a small way of showing how much I appreciate you.",
    "Thank you, {name}. I really appreciate you.", "Thank you, {name}! You're the kind of person I'd save the last slice for."],
  "just-because": ["Hi {name}! No special reason. I saw this, thought of you, and wanted you to have it. I hope it makes you smile.",
    "For you, {name}, just because.", "Hi {name}! It's not your birthday and I haven't done anything wrong. I just like you."]
};
const CARD_SUBJECT = { "birthday": "Happy birthday!", "christmas": "Merry Christmas!", "valentines": "Happy Valentine's Day", "mothers-day": "Happy Mother's Day", "fathers-day": "Happy Father's Day",
  "anniversary": "Happy anniversary", "wedding": "Congratulations!", "graduation": "Congratulations, graduate!", "thank-you": "Thank you", "just-because": "A little something for you" };
const cardArt = occasion => artFor(occasion) ?? "just-because";
// The cards offered: this occasion's two designs (Just because when there is no match), then the general ones by group.
// A card whose picture has not arrived is not offered.
const cardByKey = key => state.greetingCards.find(c => c.key === key && c.picture) ?? null;
const occasionCards = occasion => state.greetingCards.filter(c => c.kind === "occasion" && c.occasion === cardArt(occasion) && c.picture);
const generalCards = () => state.greetingCards.filter(c => c.kind === "general" && c.picture);
/** The occasion's painted design; the line art is there to pick. */
function defaultCard(occasion) {
  const pair = occasionCards(occasion);
  return (pair.find(c => c.key.endsWith("-warm")) ?? pair[0] ?? generalCards()[0])?.key ?? null;
}
const cardFile = g => (cardByKey(g.card) ?? cardByKey(defaultCard(g.occasion)))?.file ?? `${cardArt(g.occasion)}-warm.jpg`;
const defaultFrom = () => (state.user?.name ? `Love, ${state.user.name}` : "");
/** A card's From line: what was saved (an empty line stays empty), or one made from the shopper's name. */
const withFrom = greeting => ({ ...greeting, from: greeting.from ?? defaultFrom() });
const newGreeting = occasion => ({ occasion: occasion || "Just because", card: defaultCard(occasion), text: CARD_WORDING[cardArt(occasion)][0], from: defaultFrom(), edited: false });
const signedWords = (words, from) => (from ? `${words}\n${from}` : words);

/** A card is made as soon as a gift is chosen: the picture for the occasion and a ready wording, to change as you like. */
function ensureGreeting() {
  if (state.greeting || !state.session?.choice) return;
  state.greeting = newGreeting(state.session.answers.occasion);
}

// ---- step 36: each of the editor's choice rows is one strip on a single line, five choices in view (four on a narrow
// screen), moved sideways: native scrolling (touch, trackpad, Shift + wheel), a mouse drag, or its arrows.
const STRIP_WORDS = { border: ["Earlier borders", "More borders"], stickers: ["Earlier stickers", "More stickers"] };
const STRIP_CHEVRON = d => `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const stripHtml = (kind, label, items, words = STRIP_WORDS[kind]) => `<div class="strip" data-strip="${esc(kind)}">
    <button type="button" class="strip-arrow prev" data-strip-arrow="-1" aria-label="${esc(words[0])}" hidden>${STRIP_CHEVRON("M10 3 5 8l5 5")}</button>
    <div class="strip-track" role="group" aria-label="${esc(label)}">${items}</div>
    <button type="button" class="strip-arrow next" data-strip-arrow="1" aria-label="${esc(words[1])}" hidden>${STRIP_CHEVRON("m6 3 5 5-5 5")}</button></div>`;
/**
 * The pictures, one strip per kind (the user's request after step 36), each with its small name above it: this occasion's
 * (its theme label), then each general group in the order of the list; a group with no name is "More cards".
 */
function cardPickerHtml(g) {
  const general = generalCards(), groups = [...new Set(general.map(c => c.group))];
  const kinds = [{ id: "occasion", name: THEMES[cardArt(g.occasion)]?.label ?? "This occasion", cards: occasionCards(g.occasion) },
    ...groups.map(group => ({ id: group ?? "more", name: group ?? "More cards", cards: general.filter(c => c.group === group) }))].filter(k => k.cards.length);
  const art = c => `<button type="button" class="art" data-action="greeting-card" data-card="${esc(c.key)}" aria-pressed="${c.key === g.card}" title="${esc(c.label)}" aria-label="${esc(c.label)} card" style="background-image:url('assets/cards/${esc(c.file)}')"></button>`;
  return kinds.map(k => `<div class="picture-kind"><span class="strip-name">${esc(k.name)}</span>
    ${stripHtml(`picture:${k.id}`, `${k.name} pictures`, k.cards.map(art).join(""), [`Earlier ${k.name} pictures`, `More ${k.name} pictures`])}</div>`).join("");
}
/** Where each strip of the chat on screen is scrolled to, by kind, so a redraw puts it back. */
function stripPlaces() {
  return Object.fromEntries([...document.querySelectorAll("#greeting-panel .strip")].map(s => [s.dataset.strip, s.querySelector(".strip-track").scrollLeft]));
}
/** After a redraw: each strip where it was, or (drawn the first time) with its chosen item in view. Then its arrows. */
function placeStrips(places = {}) {
  for (const strip of document.querySelectorAll("#greeting-panel .strip")) {
    const track = strip.querySelector(".strip-track");
    if (places[strip.dataset.strip] != null) track.scrollTo({ left: places[strip.dataset.strip], behavior: "instant" });
    else { const chosen = track.querySelector('[aria-pressed="true"]'); if (chosen) stripReveal(chosen, "instant"); }
    updateStrip(strip);
  }
}
/** Bring an item of a strip into view (as the first in view, or as far as the strip goes); nothing moves if it is in view. */
function stripReveal(item, behavior = reduceMotion() ? "instant" : "smooth") {
  const track = item?.closest(".strip-track");
  if (!track) return;
  const start = item.offsetLeft - track.firstElementChild.offsetLeft, end = start + item.offsetWidth;
  const pad = parseFloat(getComputedStyle(track).paddingLeft) || 0;
  if (start >= track.scrollLeft - 1 && end <= track.scrollLeft + track.clientWidth - 2 * pad + 1) return;
  track.scrollTo({ left: Math.min(start, track.scrollWidth - track.clientWidth), behavior });
}
/** Arrows only at an end that can move further, and a soft fade on an edge that has more. */
function updateStrip(strip) {
  const track = strip?.querySelector(".strip-track");
  if (!track) return;
  const max = track.scrollWidth - track.clientWidth, more = max > 1;
  const atStart = track.scrollLeft <= 1, atEnd = track.scrollLeft >= max - 1;
  strip.querySelector(".strip-arrow.prev").hidden = !more || atStart;
  strip.querySelector(".strip-arrow.next").hidden = !more || atEnd;
  strip.toggleAttribute("data-more-start", more && !atStart);
  strip.toggleAttribute("data-more-end", more && !atEnd);
}
/** One view of a strip: the distance from its first item to the first item of the next view. */
function stripView(track) {
  const items = track.children, gap = parseFloat(getComputedStyle(track).columnGap) || 0;
  const per = Math.max(1, Math.round((track.clientWidth - 2 * (parseFloat(getComputedStyle(track).paddingLeft) || 0) + gap) / ((items[0]?.offsetWidth ?? 1) + gap)));
  return items[per] ? items[per].offsetLeft - items[0].offsetLeft : track.clientWidth;
}
/** Wait until a strip stops scrolling (or a little while). */
const stripSettled = (track, ms = 900) => new Promise(resolve => {
  let done = false, quiet;
  const finish = () => { if (done) return; done = true; track.removeEventListener("scroll", onScroll); clearTimeout(quiet); resolve(); };
  const onScroll = () => { clearTimeout(quiet); quiet = setTimeout(finish, 120); };
  track.addEventListener("scroll", onScroll);
  quiet = setTimeout(finish, 120);
  setTimeout(finish, ms);
});

// ---- the card's border (step 28): None first, then one small swatch per border in frames.json.
const frameByKey = key => (key ? state.frames.find(f => f.key === key) ?? null : null);
function framePickerHtml(g) {
  if (!state.frames.length) return "";
  const current = frameByKey(g.frame)?.key ?? "";
  // A picture border shows its small thumb (step 29); the full picture loads only when it is chosen.
  const face = f => f.kind === "image" && f.thumb ? `<img src="assets/cards/${esc(f.thumb)}" alt="" loading="lazy" draggable="false">`
    : `<canvas width="120" height="160" data-frame-swatch="${esc(f.key)}" aria-hidden="true"></canvas>`;
  const swatch = f => `<button type="button" class="frame-swatch" data-action="greeting-frame" data-frame="${esc(f.key)}" aria-pressed="${current === f.key}" aria-label="${esc(f.label)}" title="${esc(f.label)}">${face(f)}</button>`;
  return `<div class="field-block"><span>Border</span>${stripHtml("border", "Border", `<button type="button" class="frame-swatch none" data-action="greeting-frame" data-frame="" aria-pressed="${current === ""}" aria-label="None"><span>None</span></button>${state.frames.map(swatch).join("")}`)}</div>`;
}
// ---- sticker sets (step 29): None first, then one swatch per set (its thumb on paper).
const stickerByKey = key => (key ? (state.stickers ?? []).find(s => s.key === key) ?? null : null);
function stickerPickerHtml(g) {
  if (!state.stickers?.length) return "";
  const current = stickerByKey(g.sticker)?.key ?? "";
  const swatch = s => `<button type="button" class="frame-swatch sticker-swatch" data-action="greeting-sticker" data-sticker="${esc(s.key)}" aria-pressed="${current === s.key}" aria-label="${esc(s.label)}" title="${esc(s.label)}"><img src="assets/cards/${esc(s.thumb ?? s.file)}" alt="" loading="lazy" draggable="false"></button>`;
  return `<div class="field-block"><span>Stickers</span>${stripHtml("stickers", "Stickers", `<button type="button" class="frame-swatch none" data-action="greeting-sticker" data-sticker="" aria-pressed="${current === ""}" aria-label="None"><span>None</span></button>${state.stickers.map(swatch).join("")}`)}</div>`;
}
const brokenFrames = new Set();  // thick frame pictures that would not load: the preview shows the plain card instead
let previewPaint = 0;
/** The preview's thin border and sticker set (the same drawing as the finished card, on a canvas over the picture) and the swatches. */
function paintFrames() {
  const g = state.greeting, preview = document.getElementById("greeting-frame-art"), stickers = document.getElementById("greeting-sticker-art");
  if (preview && g) {
    const c = preview.getContext("2d"), run = ++previewPaint, frame = frameByKey(g.frame), sticker = stickerByKey(g.sticker);
    (async () => {
      const thin = isThickFrame(frame) ? null : frame;
      const art = sticker ? await loadImage(`assets/cards/${sticker.file}`).catch(() => null) : null;
      if (thin?.kind === "image") await loadImage(`assets/cards/${thin.file}`).catch(() => null);
      if (run !== previewPaint) return;  // a newer choice is being drawn
      c.clearRect(0, 0, preview.width, preview.height);
      await drawFrame(c, thin, { width: preview.width, height: preview.height }).catch(() => {});
      if (stickers) {
        const s = stickers.getContext("2d");
        s.clearRect(0, 0, stickers.width, stickers.height);
        if (art) s.drawImage(art, 0, 0, stickers.width, stickers.height);
      }
    })();
    // A thick frame that cannot load: the plain card at full size, as the drawing does.
    if (isThickFrame(frame) && !brokenFrames.has(frame.file)) {
      loadImage(`assets/cards/${frame.file}`).catch(() => { brokenFrames.add(frame.file); if (state.greeting === g) renderSessionView({ scroll: false }); });
    }
  }
  for (const canvas of document.querySelectorAll("canvas[data-frame-swatch]")) {
    const c = canvas.getContext("2d");
    c.clearRect(0, 0, canvas.width, canvas.height);
    drawFrame(c, frameByKey(canvas.dataset.frameSwatch), { width: canvas.width, height: canvas.height, weight: 4.5, spread: 2.4 }).catch(() => {});
  }
}

// ---- step 30: changes in place in the chat. The page is still redrawn (the safe way); what moves is only the part that
// changed, from a snapshot of how it looked just before. Copies used for a cross-fade are marked .xfade-ghost, have no ids,
// and are removed when they finish or when the next redraw replaces the page. Not with reduced motion, nor while a
// story is skipping.
const inPlace = () => !reduceMotion() && !storySkip;
const pct = (n, of) => `${((n / of) * 100).toFixed(4)}%`;
/** A canvas copied as an image element (cloneNode leaves canvases blank). */
function canvasCopy(canvas, cls) {
  if (!canvas) return null;
  const copy = document.createElement("canvas");
  copy.width = canvas.width; copy.height = canvas.height; copy.className = `${canvas.className} ${cls}`;
  copy.getContext("2d").drawImage(canvas, 0, 0);
  copy.setAttribute("aria-hidden", "true");
  return copy;
}
/** How the card preview looks now: its boxes (in % of their parents), its layers, and a copy of the whole face. */
function previewSnapshot() {
  const preview = document.getElementById("greeting-preview");
  if (!preview) return null;
  const clip = preview.querySelector(".greeting-clip"), face = preview.querySelector(".greeting-face");
  const box = (el, parent) => { const r = el.getBoundingClientRect(), p = parent.getBoundingClientRect();
    return { left: pct(r.left - p.left, p.width), top: pct(r.top - p.top, p.height), width: pct(r.width, p.width), height: pct(r.height, p.height) }; };
  const faceCopy = face.cloneNode(true);
  faceCopy.querySelectorAll(".xfade-ghost").forEach(el => el.remove());
  faceCopy.querySelectorAll("canvas").forEach((cv, i) => {
    const live = face.querySelectorAll("canvas:not(.xfade-ghost)")[i];
    const copy = canvasCopy(live, "xfade-ghost");
    if (copy) cv.replaceWith(copy);
  });
  faceCopy.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
  faceCopy.removeAttribute("id");
  faceCopy.classList.add("xfade-ghost");
  return { clip: box(clip, preview), face: box(face, clip), faceCopy,
    frame: canvasCopy(document.getElementById("greeting-frame-art"), "xfade-ghost"),
    sticker: canvasCopy(document.getElementById("greeting-sticker-art"), "xfade-ghost"),
    thick: preview.querySelector(".greeting-thick:not(.xfade-ghost)")?.cloneNode(true) ?? null,
    frameKey: state.greeting?.frame ?? null, stickerKey: state.greeting?.sticker ?? null };
}
const fadeOutGhost = (el, ms, easing) => {
  el.classList.add("xfade-ghost");
  el.removeAttribute("id");
  el.style.pointerEvents = "none";
  const a = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing, fill: "forwards" });
  a.finished.then(() => el.remove(), () => el.remove());
  return a;
};
/**
 * A card change in the preview (T-3): kind "face" (picture or wording) cross-fades the face; "frame" cross-fades the
 * border and, when the face's box changes (a thick border on or off), moves the face to its new box; "sticker" fades
 * the old stickers out and pops the new ones in. The pictures are loaded first so the new state is drawn at once.
 */
async function changeCard(kind, apply) {
  const g = state.greeting;
  const before = inPlace() ? previewSnapshot() : null;
  apply();
  const frame = frameByKey(g?.frame), sticker = stickerByKey(g?.sticker);
  await Promise.all([frame?.kind === "image" ? loadImage(`assets/cards/${frame.file}`).catch(() => null) : null,
    sticker ? loadImage(`assets/cards/${sticker.file}`).catch(() => null) : null]);
  if (state.greeting !== g) return;
  renderSessionView({ scroll: false });
  if (before) animatePreview(kind, before);
}
function animatePreview(kind, before) {
  const preview = document.getElementById("greeting-preview");
  if (!preview) return;
  const clip = preview.querySelector(".greeting-clip"), face = preview.querySelector(".greeting-face");
  const enter = ease("enter");
  if (kind === "face") {
    clip.appendChild(before.faceCopy);
    Object.assign(before.faceCopy.style, { left: before.face.left, top: before.face.top, width: before.face.width, height: before.face.height, zIndex: 3 });
    fadeOutGhost(before.faceCopy, 200, enter);
    return;
  }
  if (kind === "frame") {
    if ((before.frameKey ?? null) === (state.greeting?.frame ?? null)) return;
    // The face moves from its old box to its new one (240 ms) when the border's opening differs.
    const now = { clip: { left: clip.style.left, top: clip.style.top, width: clip.style.width, height: clip.style.height }, face: { left: face.style.left, top: face.style.top, width: face.style.width, height: face.style.height } };
    const moved = ["left", "top", "width", "height"].some(k => Math.abs(parseFloat(before.clip[k]) - parseFloat(now.clip[k])) > 0.05 || Math.abs(parseFloat(before.face[k]) - parseFloat(now.face[k])) > 0.05);
    if (moved) {
      clip.animate([before.clip, now.clip], { duration: 240, easing: enter });
      face.animate([before.face, now.face], { duration: 240, easing: enter });
    }
    // The old border fades out, the new one in (200 ms).
    if (before.thick) { preview.appendChild(before.thick); fadeOutGhost(before.thick, 200, enter); }
    if (before.frame) { face.insertBefore(before.frame, face.querySelector("#greeting-sticker-art")); fadeOutGhost(before.frame, 200, enter); }
    const newThick = preview.querySelector("#greeting-thick-art"), newThin = document.getElementById("greeting-frame-art");
    for (const el of [newThick, newThin]) el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: enter });
    return;
  }
  if (kind === "sticker") {
    if ((before.stickerKey ?? null) === (state.greeting?.sticker ?? null)) return;
    if (before.sticker) { face.insertBefore(before.sticker, face.querySelector(".greeting-text")); fadeOutGhost(before.sticker, 120, ease("exit")); }
    const fresh = document.getElementById("greeting-sticker-art");
    if (state.greeting?.sticker && fresh) fresh.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: ease("pop") });
  }
}
/**
 * The two doors (T-3): on a wide page the columns change width over 350 ms instead of jumping; on a phone (one column)
 * the side shown cross-fades in 180 ms.
 */
function changeDoors(apply) {
  const old = document.querySelector("#results-live .doors");
  const animate = inPlace() && old;
  const wasColumns = animate ? getComputedStyle(old).gridTemplateColumns : null;
  const phone = matchMedia("(max-width: 760px)").matches;
  let ghost = null, at = null;
  if (animate && phone) {
    const host = old.closest("#results-live"), r = old.getBoundingClientRect(), h = host.getBoundingClientRect();
    ghost = old.cloneNode(true);
    ghost.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
    at = { top: r.top - h.top, left: r.left - h.left, width: r.width };
  }
  apply();
  renderSessionView({ scroll: false });
  const doors = document.querySelector("#results-live .doors");
  if (!animate || !doors) return;
  if (!phone) {
    const columns = getComputedStyle(doors).gridTemplateColumns;
    if (columns !== wasColumns) doors.animate([{ gridTemplateColumns: wasColumns }, { gridTemplateColumns: columns }], { duration: 350, easing: ease("door") });
    return;
  }
  const host = doors.closest("#results-live");
  host.classList.add("has-ghost");
  Object.assign(ghost.style, { position: "absolute", top: `${at.top}px`, left: `${at.left}px`, width: `${at.width}px`, margin: 0 });
  host.appendChild(ghost);
  fadeOutGhost(ghost, 180, ease("enter")).finished.then(() => host.classList.remove("has-ghost"), () => {});
  doors.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: ease("enter") });
}

/** A story chat reopened after it has played: its made-up address is filled in again (it is not stored anywhere). */
function storyAddress() {
  const story = state.stories.find(st => st.id === state.session?.answers?.story_id);
  return story?.demo && state.playing?.sessionId !== state.session.id ? story.demo.card.to : "";
}

function greetingHtml() {
  const g = state.greeting;
  if (!g) return "";
  const key = cardArt(g.occasion), words = onCard(g.text);
  const who = rawName() && !rawName().startsWith("My ") ? ` for ${esc(rawName())}` : "";
  const layout = layoutFor(g, words, g.from), fromLine = previewFromHtml(g, layout.size);
  // Step 29: the card face is its own element (its own container, so its words scale with it). With a thick frame it is
  // placed smaller inside the opening (frameFace, as the drawing does), clipped to it, on paper, with the frame on top.
  const frame = frameByKey(g.frame), thick = isThickFrame(frame) && !brokenFrames.has(frame.file);
  const geo = thick ? frameFace(frame.opening) : null, pct = n => `${(n * 100).toFixed(4)}%`;
  const clipStyle = geo ? `left:${pct(geo.clip.x)};top:${pct(geo.clip.y)};width:${pct(geo.clip.w)};height:${pct(geo.clip.h)}` : "left:0;top:0;width:100%;height:100%";
  const faceStyle = geo ? `left:${pct((geo.x - geo.clip.x) / geo.clip.w)};top:${pct((geo.y - geo.clip.y) / geo.clip.h)};width:${pct(geo.w / geo.clip.w)};height:${pct(geo.h / geo.clip.h)}` : "left:0;top:0;width:100%;height:100%";
  return `<section class="panel" id="greeting-panel"><h2>Your card${who}</h2>
    <p class="muted small">Made for you when you chose the gift. Change the picture or the words, then copy it or send it by email.</p>
    <div class="card-editor">
      <div class="greeting${thick ? " thick" : ""}${g.from ? " has-from" : ""}" id="greeting-preview">
        <div class="greeting-clip" style="${clipStyle}">
          <div class="greeting-face" id="greeting-face" style="${faceStyle};background-image:url('assets/cards/${esc(cardFile(g))}')">
            <canvas class="greeting-frame" id="greeting-frame-art" width="1080" height="1440" aria-hidden="true"></canvas>
            <canvas class="greeting-frame" id="greeting-sticker-art" width="1080" height="1440" aria-hidden="true"></canvas>
            <div class="greeting-text" id="greeting-text" style="${previewTextStyle(layout)}">${esc(layout.lines.join("\n"))}</div>
            <div class="greeting-from" id="greeting-from-line" style="${fromLine.style}">${fromLine.html}</div>
            <div class="greeting-mark">${SPARK}<span>Walmart</span></div>
          </div>
        </div>
        ${thick ? `<img class="greeting-thick" id="greeting-thick-art" src="assets/cards/${esc(frame.file)}" alt="" aria-hidden="true" draggable="false">` : ""}
      </div>
      <div class="stack">
        <div class="field-block"><span>Picture</span>${cardPickerHtml(g)}</div>
        ${framePickerHtml(g)}
        ${stickerPickerHtml(g)}
        <div class="field-block"><span>Words</span>
          <div class="chips">${WORDING_LABELS.map((label, i) => `<button type="button" class="chip" data-action="greeting-wording" data-index="${i}" aria-pressed="${g.text === CARD_WORDING[key][i]}">${label}</button>`).join("")}
            ${g.agentText ? `<button type="button" class="chip" data-action="greeting-wording" data-index="agent" aria-pressed="${g.text === g.agentText}">Written for you</button>` : ""}</div>
          <textarea id="greeting-input" rows="5" maxlength="280" aria-label="Card message">${esc(words)}</textarea>
        </div>
        <label class="field-block"><span>From</span>
          <input type="text" id="greeting-from" maxlength="60" placeholder="Love from your mom" value="${esc(g.from ?? "")}">
          <span class="hint">Shown at the bottom of the card. Leave it empty for none.</span></label>
        <label class="check small"><input type="checkbox" id="greeting-remember"> Remember this as an example of how I write</label>
        <div class="row">
          <button type="button" class="btn ghost small" data-action="greeting-copy-picture">Copy card</button>
          <button type="button" class="btn ghost small" data-action="greeting-copy">Copy words</button>
          <button type="button" class="btn ghost small" data-action="greeting-download">Download</button>
        </div>
        <form id="greeting-email" class="send-form" novalidate>
          <div class="mail-slot">${mailLineHtml({ panel: true })}</div>
          <div class="email-row"><input type="email" id="greeting-to" placeholder="${esc(defaultTo() ?? "alex@example.com")}" aria-label="Email address to send the card to" value="${esc(storyAddress())}"></div>
          <p class="hint send-hint">${SEND_HINT()}</p>
          <div class="send-row">${sendButtonHtml(g)}</div>
          <div class="default-slot">${defaultSenderHtml()}</div>
          <p class="send-status small" id="send-status" role="status" hidden></p>
        </form>
      </div></div></section>`;
}

// Step 19: one Send button. It saves the card, emails it from the connected Gmail (nothing for a made-up address),
// shows Sent, the concierge closes the chat with a line, and the ending comes up. Sent once and unchanged since: Sent
// with its date; changed after sending: Send again.
const SENT_TICK = `<svg class="sent-tick" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
function sendButtonHtml(g) {
  const sent = g.sentAt && !g.changedSinceSent;
  if (sent) return `<button class="btn sent" type="submit" id="greeting-send" disabled aria-disabled="true">${SENT_TICK}Sent</button><p class="sent-line small" role="status">Sent on ${esc(fmtDate(g.sentAt))}</p>`;
  return `<button class="btn" type="submit" id="greeting-send">${g.sentAt || g.sentBefore ? "Send again" : "Send"}</button>`;
}
/** Anything on the card changed after it was sent: the button offers Send again (in place, no redraw). */
function cardChanged() {
  const g = state.greeting;
  if (!g || !(g.sentAt || g.sentBefore) || g.changedSinceSent) return;
  g.changedSinceSent = true;
  const row = document.querySelector("#greeting-email .send-row");
  if (row) row.innerHTML = sendButtonHtml(g);
}

const SECTION_LABELS = { likes: "Likes", dislikes: "Avoid", owns: "Already has", dates: "Important dates", notes: "Notes", style: "My style", message_sample: "How I write" };
const SOURCE_LABELS = { questionnaire: "from your answers", shopper_said: "you said", inferred: "suggested by the assistant", button: "from a button you pressed", gift: "from a gift you gave" };
function entryHtml(e) {
  return `<li class="entry ${e.status === "pending" ? "pending" : ""}"><span><strong>${esc(SECTION_LABELS[e.section] ?? e.section)}:</strong> ${esc(e.value)}
    <span class="src">${esc(SOURCE_LABELS[e.source] ?? e.source)} · ${esc(fmtDate(e.date))}${e.status === "pending" ? " · not saved yet" : ""}</span></span>
    <span class="ops">${e.status === "pending" && !state.session ? `<button type="button" data-action="entry-keep" data-entry="${e.id}">Keep</button>` : ""}
    <button type="button" data-action="entry-remove" data-entry="${e.id}">Remove</button></span></li>`;
}

/** A small gift box drawn in code: where a picture of the gift box is missing (steps 15 and 18). */
const DRAWN_BOX = `<svg class="drawn-box" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="2" y="7" width="16" height="12" rx="1.5" fill="#0053e2"/>
  <rect x="1" y="4.5" width="18" height="4" rx="1" fill="#0053e2"/><rect x="1" y="7.5" width="18" height="1" fill="#002e99"/>
  <rect x="9" y="4.5" width="2" height="14.5" fill="#ffc220"/><rect x="2" y="11.5" width="16" height="2" fill="#ffc220"/><circle cx="10" cy="12.5" r="2.6" fill="#fff"/></svg>`;
/** The small gift box at the start of "You chose …" (decorative): the closed box the gift went into (step 18). */
const CHOSEN_BOX = `<img class="chosen-box" src="assets/giftbox/box-closed.png" alt="" draggable="false">`;
function cardDraftHtml() {
  const s = state.session, r = s.recipient;
  if (!s.choice || !r) return "";
  const pending = r.entries.filter(e => e.status === "pending");
  const several = (s.choice.itemIds?.length ?? 1) > 1;
  const checked = s.choice.checkedOutAt ? `<span class="checked-tag">${TICK}Checked out (demo)</span><span class="checked-note">${CHECKOUT_NOTE}</span>` : "";
  const intro = `<p>${CHOSEN_BOX}<strong>You chose ${esc(s.choice.title)}.</strong> ${r.hasCard ? `${several ? "They're" : "It's"} on ${esc(r.name)}'s gift history.` : ""}${checked}</p>`;
  const message = "";
  if (!pending.length) return `<section class="panel stack" id="card-draft">${intro}<div class="row"><a class="btn ghost small" href="#/r/${r.id}">Open ${esc(r.name)}'s preference card</a>${message}</div></section>`;
  return `<section class="panel stack" id="card-draft">${intro}
    <h2>${r.hasCard ? `New for ${esc(r.name)}'s preference card` : `Save a preference card for ${esc(r.name)}?`}</h2>
    <p class="muted small">Next time you shop for them the chat starts from this, and skips what they have. Remove anything you'd rather not keep.</p>
    <ul class="entry-list">${pending.map(e => entryHtml(e)).join("")}</ul>
    <div class="row"><button type="button" class="btn small" data-action="confirm-card" data-recipient="${r.id}">${r.hasCard ? "Add to card" : "Save card"}</button>${message}</div></section>`;
}

/** Step 32: "Not this time: Watches (paused on the card)", linking to the card, when the card set interests aside. */
function skippedLine(a, recipient) {
  const list = Array.isArray(a._card_skipped) ? a._card_skipped : [];
  if (!list.length) return "";
  const text = list.map(x => `${x.label} (${x.why === "paused" ? "paused on the card" : "on the Avoid list"})`).join(", ");
  const href = recipient?.id != null ? `#/r/${recipient.id}` : null;
  return `<p class="brief-skipped">Not this time: ${href ? `<a href="${href}">${esc(text)}</a>` : esc(text)}</p>`;
}
function briefChips(a, timing) {
  const chips = [];
  // Step 37: an answer that came from a questionnaire default (and is still that default) is marked "default".
  const marked = new Set(Object.entries(a._defaults ?? {}).filter(([id, v]) => JSON.stringify(a[id]) === JSON.stringify(v)).map(([id]) => id));
  const add = (text, id = null) => chips.push({ text, isDefault: Boolean(id) && marked.has(id) });
  if (a.relationship) add(a.relationship);
  if (a.age != null) add(`Age ${a.age}`);
  if (a.budget) add(`Up to ${shortMoney(a.budget)}`, "budget");
  for (const i of a.interests ?? []) add(interestLeaf(i), "interests");
  if (a.custom_interest) add(a.custom_interest);
  if (a.exclusions) add(`Avoid: ${a.exclusions}`);
  if (a.gift_type) add(a.gift_type === "Curated bundle" && a.bundle_size ? `Bundle of ${a.bundle_size}` : a.gift_type, a.gift_type === "Curated bundle" && marked.has("bundle_size") ? "bundle_size" : "gift_type");
  if (a.delivery_deadline) add(a.delivery_deadline === "Flexible" ? "Flexible date" : `${timing?.daysLeft ?? ""} day${timing?.daysLeft === 1 ? "" : "s"} left`.trim(), "delivery_deadline");
  if (a.delivery_zip) add(`ZIP ${a.delivery_zip}`, "delivery_zip");
  if (a.occasion && marked.has("occasion")) chips.unshift({ text: a.occasion, isDefault: true });
  return chips.map(c => `<span class="tag plain${c.isDefault ? " defaulted" : ""}">${esc(c.text)}${c.isDefault ? ` <small class="chip-default">· default</small>` : ""}</span>`).join("");
}

/**
 * The conversation. Each message carries a key; one that was already on screen before this redraw (seen) does not play
 * its entrance again, so a redraw (for example when the theme changes) only brings in what is new.
 */
function threadHtml(seen = new Set(), pendingBefore = null) {
  const s = state.session;
  const items = s.thread.filter(m => m.text || m.ui);
  const lastAsk = items.findLast?.(m => m.ui?.kind === "ask") ?? [...items].reverse().find(m => m.ui?.kind === "ask");
  const latestVersion = s.versions.at(-1)?.version ?? null;
  const hasMarker = items.some(m => m.ui?.kind === "results" && m.ui.version === latestVersion);
  const out = [];
  // The answer just sent was on screen already (as the message being sent): it stays put when it comes back stored.
  let pending = seen.has("pending") ? pendingBefore : null;
  const keyed = (html, key, wasSeen = seen.has(key)) => html.replace('class="msg ', `data-key="${esc(key)}" class="msg ${wasSeen ? "seen " : ""}`);
  for (const m of items) {
    const key = m.id != null ? `m${m.id}` : `t${out.length}`;
    if (m.ui?.kind === "ask") out.push(keyed(askHtml(m, s.status === "intake" && m === lastAsk && items.at(-1) === m && !state.sending), key));
    // Only the latest set is shown, where it arrived; earlier sets stay on the server.
    else if (m.ui?.kind === "results") { if (m.ui.version === latestVersion) out.push(resultsHtml(s.recommendations, true)); }
    // Nothing found (step 25): the line, where it got stuck, and its one-tap ways on while it is the latest word.
    else if (m.ui?.kind === "stuck") out.push(keyed(bubble("assistant", stuckHtml(m, items.at(-1) === m && !s.running && !state.sending), "stuck"), key));
    else if (m.text) {
      const was = seen.has(key) || (pending != null && m.role === "user" && m.text === pending);
      if (was && !seen.has(key)) pending = null;
      out.push(keyed(bubble(m.role, `<p>${esc(withName(m.text))}</p>`), key, was));
    }
  }
  // Chats saved before results were marked in the conversation still show their latest set.
  if (s.recommendations && !hasMarker) out.push(resultsHtml(s.recommendations, true));
  if (state.pendingText) out.push(keyed(bubble("user", `<p>${esc(state.pendingText)}</p>`), "pending"));
  // The picks already written (step 22) sit where the finished set will be, above the progress, so nothing moves when
  // the progress goes and the final set takes their place.
  const partial = s.running && !s.recommendations && state.partial;
  if (partial) out.push(`<div id="partial-slot">${partialHtml()}</div>`);
  if (s.running || state.sending) {
    out.push(keyed(bubble("assistant", `<div id="progress-slot">${progressHtml()}</div>`, "working"), "working"));
    if (s.running && !s.recommendations && !partial) out.push(skeletonHtml());
  }
  return out.join("");
}

/** A "nothing found" line (step 25): the apology, where the search got stuck, and up to four buttons. */
function stuckHtml(m, live) {
  const ui = m.ui ?? {};
  const ways = live && ui.buttons?.length
    ? `<div class="chips stuck-ways">${ui.buttons.map(b => `<button type="button" class="chip" data-action="adjust" data-adjust="${esc(b.action)}" data-value="${esc(b.value ?? "")}">${esc(b.label)}</button>`).join("")}</div>` : "";
  return `<p>${esc(m.text ?? "")}</p>${ui.detail ? `<p class="small muted stuck-detail">${esc(ui.detail)}</p>` : ""}${ways}`;
}
/** A tap on one of those buttons: it shows as the shopper's own line, the brief changes on the server, the search runs again. */
async function adjustSearch(target) {
  const s = state.session;
  if (s.running || state.sending) return;
  const label = target.textContent.trim();
  state.pendingText = label; s.running = true;
  renderSessionView();
  try {
    await api(`/api/sessions/${s.id}/adjust`, { method: "POST", body: { action: target.dataset.adjust, value: target.dataset.value || undefined } });
    state.pendingText = null;
    s.thread.push({ role: "user", text: label });
    renderSessionView();
    listen(s.id);
  } catch (error) {
    state.pendingText = null; s.running = false;
    renderSessionView();
    toast(error.message);
  }
}

/** The partial set as the results section, its Choose buttons waiting. */
function partialHtml() {
  state.finishing = true;
  try { return resultsHtml(state.partial, true); } finally { state.finishing = false; }
}
/** A new partial set (step 22): only the slot changes; picks already shown keep their place and do not animate again. */
function showPartial(first) {
  const slot = document.getElementById("partial-slot");
  if (!slot) {
    renderSessionView({ scroll: false });
  } else {
    const windows = [...slot.querySelectorAll(".more-window")].map(w => w.scrollTop);
    const active = slot.contains(document.activeElement) ? document.activeElement : null;
    const focusSel = active?.dataset.action ? `[data-action="${active.dataset.action}"]${active.dataset.item ? `[data-item="${CSS.escape(active.dataset.item)}"]` : ""}` : null;
    slot.innerHTML = partialHtml();
    slot.querySelectorAll(".more-window").forEach((w, i) => { w.scrollTop = windows[i] ?? 0; });
    if (focusSel) slot.querySelector(focusSel)?.focus({ preventScroll: true });
  }
  markNewPicks(document.getElementById("partial-slot") ?? document);
  if (first) document.getElementById("partial-slot")?.scrollIntoView({ behavior: reduceMotion() ? "instant" : "smooth", block: "start" });
}
/** Picks not on screen before come in with the usual entrance; ones already shown stay still. */
function markNewPicks(root) {
  for (const el of root.querySelectorAll("[data-pkey]")) {
    if (state.pickKeys.has(el.dataset.pkey)) continue;
    state.pickKeys.add(el.dataset.pkey);
    if (!reduceMotion()) el.classList.add("pick-in");
  }
}

function composerHtml() {
  const s = state.session, intake = s.status === "intake";
  const speech = Boolean(speechApi());
  const busy = s.running || state.sending;
  const placeholder = intake ? (speech ? "Type or speak your answer" : "Type your answer") : "Ask for a change, or send a photo of something they'd like";
  return `<div class="composer-wrap">
    ${state.attachment ? `<div class="attach"><img src="${state.attachment.preview}" alt=""><span>Photo attached</span><button type="button" class="linkish" data-action="clear-photo">Remove</button></div>`
      : intake && s.photoKept ? `<div class="attach kept"><span>${ICON.camera} Photo kept. I'll look for it when I search.</span><button type="button" class="linkish" data-action="drop-photo">Remove</button></div>` : ""}
    ${!intake && s.recommendations ? `<div class="chips quick"><button type="button" class="chip" data-action="quick" data-text="Something cheaper">Cheaper</button>
      <button type="button" class="chip" data-action="quick" data-text="Show me something more unusual">More unusual</button>
      <button type="button" class="chip" data-action="write-message">Write a card message</button></div>` : ""}
    <form id="chat-form" class="composer">
      <textarea id="chat-input" rows="1" placeholder="${placeholder}" data-placeholder="${placeholder}" aria-label="Message to the concierge" ${busy ? "disabled" : ""}></textarea>
      ${intake ? `<button type="button" class="icon-btn" data-action="open-form" title="Fill in a form instead" aria-label="Fill in a form instead">${ICON.form}</button>` : ""}
      <label class="icon-btn" title="Send a photo">${ICON.camera}<span class="sr">Send a photo</span><input type="file" id="photo-input" accept="image/*" hidden></label>
      ${speech ? `<button type="button" class="icon-btn" id="mic" data-action="mic" title="Speak" aria-label="Speak your message" aria-pressed="false" ${busy ? "disabled" : ""}>${ICON.mic}${ICON.micStop}</button>` : ""}
      <button class="btn send" type="submit" ${busy ? "disabled" : ""} aria-label="Send">Send</button>
    </form>
    <p class="composer-note muted">${intake ? `<button type="button" class="linkish" data-action="open-form">Prefer a form? Fill it in here.</button>` : ""}
      ${s.usage?.costUsd != null ? ` AI cost for this chat so far: $${Number(s.usage.costUsd).toFixed(4)}.` : ""}</p>
  </div>`;
}

/** The chat header's buttons. While a story is playing: Replay and Skip; afterwards Replay story. */
function headerButtons(story, s) {
  const playing = story && state.playing?.sessionId === s.id;
  const buttons = playing
    ? `<button type="button" class="btn ghost small" data-action="story-replay" data-session="${s.id}" data-story="${esc(story.id)}" data-own="0">Replay</button><button type="button" class="btn ghost small" data-action="story-skip" ${storySkip ? "disabled" : ""}>Skip</button>`
    : story ? `<button type="button" class="btn ghost small" data-action="story-replay" data-session="${s.id}" data-story="${esc(story.id)}" data-own="${s.ownContent ? 1 : 0}">Replay story</button>` : "";
  return `${buttons}<a class="btn ghost small" href="#/gifts">All gift chats</a>`;
}

let pendingShown = null;  // the message being sent, as last drawn (see threadHtml)
let alignedAsk = null;  // step 42: the question last brought to its beginning
function renderSessionView({ scroll = "end" } = {}) {
  stopMic();  // the composer is rebuilt below; a new button must not look off while an old recogniser still listens
  const s = state.session, a = s.answers;
  // A redraw of the chat already on screen: a new theme spreads, messages already shown stay still, the scroll stays.
  const onScreen = app.querySelector(`.chat-page[data-session="${s.id}"]`);
  const seen = new Set(onScreen ? [...onScreen.querySelectorAll("#thread [data-key]")].map(el => el.dataset.key) : []);
  const pendingBefore = onScreen ? pendingShown : null;
  const scrollBefore = window.scrollY;
  // While an answer with a new occasion is being sent, its theme is already showing (see sendMessage).
  const theme = applyTheme(state.themeOccasion ?? a.occasion, { redraw: Boolean(onScreen) });
  // The artwork this chat may need next: its occasion's, or (before the occasion is known) whichever choice is pointed at.
  if (a.occasion) preloadTheme(a.occasion);
  const who = rawName() ? recipientName() : (a.relationship ? `your ${a.relationship.toLowerCase()}` : null);
  const story = state.stories.find(st => st.id === a.story_id) ?? null;
  const draft = document.getElementById("chat-input")?.value ?? "";
  const email = document.querySelector(`.chat-page[data-session="${s.id}"] #greeting-to`)?.value;
  const strips = onScreen ? stripPlaces() : {};  // step 36: the strips come back where they were
  pendingShown = state.pendingText;
  app.innerHTML = `
    <div class="chat-page" data-session="${s.id}">
      <header class="chat-head">
        <div class="chat-title">${chatChip(chatFace(a, s.recipient))}<div>${backButton()}<p class="eyebrow">${esc(a.occasion ? `${theme.label} gift` : "New gift chat")}${story ? ` · ${esc(story.shopper)}'s story, shopping on ${esc(fmtDate(story.day, "long"))}` : ""}</p>
          <h1>${who ? `A gift for ${esc(who)}` : "Let's find a gift"}</h1></div></div>
        <div class="row">${headerButtons(story, s)}</div>
      </header>
      <div class="brief-bar">${briefChips(a, s.timing)}${skippedLine(a, s.recipient)}</div>
      <div class="thread" id="thread">${threadHtml(seen, pendingBefore)}</div>
      ${boxBarHtml()}
      ${cardDraftHtml()}
      ${greetingHtml()}
      <div id="thread-end"></div>
      ${composerHtml()}
    </div>`;
  const input = document.getElementById("chat-input");
  if (input && draft && !input.disabled) input.value = draft;
  // An address being typed survives a redraw (it is never saved anywhere).
  const to = document.getElementById("greeting-to");
  if (to && email) to.value = email;
  // Replacing the page can pull the scroll up for a moment; put it back where it was before any scrolling below.
  if (onScreen && Math.abs(window.scrollY - scrollBefore) > 0) window.scrollTo({ top: scrollBefore, behavior: "instant" });
  syncGiftBox();
  paintFrames();
  placeStrips(strips);
  markShown();
  const ask = document.getElementById("ask-form");
  if (ask) syncControls(ask);
  // Before the occasion is known, pointing at an occasion's choice fetches its artwork, so a spread can start at once.
  ask?.querySelectorAll('[data-field="occasion"] [data-choice]').forEach(chip => {
    const warm = () => preloadTheme(chip.dataset.choice);
    chip.addEventListener("pointerenter", warm, { once: true }); chip.addEventListener("focus", warm, { once: true }); chip.addEventListener("pointerdown", warm, { once: true });
  });
  for (const win of document.querySelectorAll(".more-window")) watchWindow(win);
  if (scroll === "end") {
    // Step 42: a question that has just appeared and is taller than the room between the header and the chat box starts
    // at its beginning, instead of at its end with the question itself off the top of the screen. A redraw of the same
    // question (an answer being picked) leaves the page where the shopper put it. Anything else goes to the end, as before.
    const card = ask?.closest("[data-key]") ?? ask?.closest(".msg") ?? ask;
    const key = card ? `${s.id}:${card.dataset?.key ?? ask.querySelectorAll("[data-field]").length}` : null;
    const head = document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 0;
    const room = innerHeight - (document.querySelector(".composer-wrap")?.offsetHeight ?? 0) - head;
    if (card && key === alignedAsk && onScreen) window.scrollTo({ top: scrollBefore, behavior: "instant" });
    else if (card && card.getBoundingClientRect().height > room - 16) {
      alignedAsk = key;
      window.scrollTo({ top: Math.max(0, card.getBoundingClientRect().top + window.scrollY - head - 8), behavior: reduceMotion() ? "instant" : "smooth" });
    } else {
      alignedAsk = key;
      document.getElementById("thread-end").scrollIntoView({ block: "end" });
    }
  }
  else if (scroll === "results") document.getElementById("results-live")?.scrollIntoView({ behavior: "smooth", block: "start" });
  else if (scroll) document.getElementById(scroll)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/** A scrolling window fades at the bottom while there is more below. */
function watchWindow(win) {
  const update = () => win.parentElement.classList.toggle("more-below", win.scrollTop + win.clientHeight < win.scrollHeight - 4);
  win.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(win.firstElementChild);
  update();
}

/** The old set fades and folds away before the new one arrives in its own place. */
async function leaveResults() {
  const old = document.getElementById("results-live");
  if (!old || reduceMotion()) return;
  old.style.height = `${old.offsetHeight}px`;
  void old.offsetHeight;  // start the fold from the current height
  old.classList.add("leaving");
  old.style.height = "0px";
  await pause(320);
}

function adoptSession(session) {
  const firstResults = !state.session?.recommendations && session.recommendations;
  if (state.session?.id !== session.id || firstResults) state.door = session.recommendations?.open ?? "both";
  state.session = session;
  if (session.greeting && !state.greeting) state.greeting = withFrom({ ...session.greeting, agentText: session.greeting.text, edited: false });
  if (state.session.choice) ensureGreeting();
}

async function loadSession(id, options) {
  const { session } = await api(`/api/sessions/${id}`);
  adoptSession(session);
  renderSessionView(options);
  if (session.running && !state.stream) listen(id);
}

function listen(id) {
  closeStream();
  state.progress = [];
  const hadResults = Boolean(state.session?.recommendations), versionBefore = state.session?.versions.at(-1)?.version ?? 0;
  const stream = state.stream = new EventSource(`/api/sessions/${id}/events`);
  state.partial = null; state.pickKeys = new Set();
  stream.onmessage = async message => {
    const event = JSON.parse(message.data);
    if (event.type === "partial") {
      // Picks the concierge has already written (step 22): shown at once, the rest as placeholders, Choose waiting.
      if (String(state.session?.id) !== String(id) || hadResults) return;
      const first = !state.partial;
      if (first) state.door = event.recommendations.open ?? "both";  // the side the final set opens, so nothing jumps
      state.partial = event.recommendations;
      state.session.running = true;
      showPartial(first);
      return;
    }
    if (event.type === "done") {
      closeStream();
      const { session } = await api(`/api/sessions/${id}`);
      if (state.session?.id !== session.id) return;
      const newVersion = (session.versions.at(-1)?.version ?? 0) > versionBefore;
      const hadPartial = Boolean(state.partial);
      if (!hadResults && session.recommendations) state.session = { ...state.session, recommendations: null };
      if (newVersion && hadResults) await leaveResults();
      if (state.session?.id !== session.id) return;
      if (hadPartial) {
        // The final set takes the partial one's place: the same picks stay still; changed or new ones come in.
        adoptSession(session);
        state.partial = null; state.progress = [];
        renderSessionView({ scroll: false });
        const live = document.getElementById("results-live");
        if (live) markNewPicks(live);
        state.pickKeys = new Set();
        document.querySelectorAll("#drawer [data-finishing]").forEach(b => { b.disabled = boxFixedNow(); b.removeAttribute("title"); b.removeAttribute("data-finishing"); });
        return;
      }
      adoptSession(session);
      if (session.greeting && event.changed?.message) {
        // New words from the concierge; the picture and From line the shopper picked stay.
        if (!state.greeting || !state.greeting.edited) state.greeting = withFrom({ ...session.greeting, card: state.greeting?.card ?? session.greeting.card, frame: state.greeting ? state.greeting.frame ?? null : session.greeting.frame ?? null, sticker: state.greeting ? state.greeting.sticker ?? null : session.greeting.sticker ?? null, from: state.greeting?.from ?? session.greeting.from, agentText: session.greeting.text, edited: false });
        else state.greeting.agentText = session.greeting.text;
      }
      state.progress = [];
      state.enterResults = newVersion;
      renderSessionView({ scroll: event.changed?.message ? "greeting-panel" : newVersion ? "results" : "end" });
      state.enterResults = false;
      return;
    }
    state.progress.push(event);
    if (state.session) state.session.running = true;
    const slot = document.getElementById("progress-slot");
    // Once picks are showing, the page stays where the shopper is reading.
    if (slot) { slot.innerHTML = progressHtml(); if (!state.partial) document.getElementById("thread-end").scrollIntoView({ block: "end" }); }
    else renderSessionView();
  };
  stream.onerror = () => { /* the browser retries; a finished run replays its events */ };
}

/** Send what the shopper typed, said or picked. During intake the answer comes straight back; afterwards the agent works and streams progress. */
async function sendMessage({ text = "", answers = null } = {}) {
  stopMic();  // words said after Send would land in a box that is about to be replaced
  const s = state.session;
  if (s.running || state.sending) return;
  const intake = s.status === "intake";
  const body = { text };
  if (intake) {
    const ask = document.getElementById("ask-form");
    noteOccasionOrigin(ask);  // the theme will spread from the occasion chosen here
    const picked = { ...(ask ? readControls(ask) : {}), ...(answers ?? {}) };
    // Step 37: with questionnaire defaults on, the controls can be sent as they are; what is empty takes its default.
    // Step 41: a photo can go with an answer or by itself; by itself it sends no answers (the question stays).
    if (state.attachment) body.image = { mediaType: state.attachment.mediaType, data: state.attachment.data };
    const photoOnly = Boolean(body.image) && !text && !Object.keys(picked).length;
    if (!photoOnly && (Object.keys(picked).length || (ask && state.intakeDefaults && !text))) body.answers = picked;
    if (!text && !body.answers && !body.image) return toast("Pick an answer or type one first.");
  } else {
    if (state.attachment) body.image = { mediaType: state.attachment.mediaType, data: state.attachment.data };
    if (!text && !body.image) return;
  }
  state.pendingText = text ? (body.image ? `${text} [photo]` : text) : body.image ? "Find something like this [photo]" : null;
  state.attachment = null;
  if (intake) state.sending = true; else s.running = true;
  const input = document.getElementById("chat-input");
  if (input) input.value = "";
  // An occasion picked in the question or the form changes the theme the moment it is sent (step 14, 7b), without
  // waiting for the reply. Typed words wait: only the server can read an occasion out of them.
  const occasion = body.answers?.occasion;
  if (intake && occasion && occasion !== s.answers.occasion) {
    state.themeOccasion = occasion;
    applyTheme(occasion, { redraw: true });
  }
  renderSessionView();
  try {
    const result = await api(`/api/sessions/${s.id}/messages`, { method: "POST", body });
    state.pendingText = null; state.sending = false; state.themeOccasion = null;
    if (intake) {
      adoptSession(result.session);
      renderSessionView();
      if (result.photoKept) toast("Photo kept. I'll look for it when I search.");
      if (result.session.running) listen(s.id);
      else document.querySelector("#ask-form .chip, #ask-form input")?.focus({ preventScroll: true });
    } else {
      // The message is stored now; show it from the server's copy once the run reports back.
      s.thread.push({ role: "user", text: body.image ? `${text || "Find something like this"} [photo]` : text });
      renderSessionView();
      listen(s.id);
    }
  } catch (error) {
    state.pendingText = null; state.sending = false; s.running = false;
    // The answer did not go through: back to the theme the chat had, cross-fading.
    if (state.themeOccasion) { state.themeOccasion = null; applyTheme(s.answers.occasion, { fade: true }); }
    renderSessionView();
    toast(error.message);
  }
}

function readPhoto(file) {
  return new Promise((resolve, reject) => {
    const image = new Image(), url = URL.createObjectURL(file);
    image.onload = () => {
      const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
      const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      resolve({ mediaType: "image/jpeg", data: dataUrl.split(",")[1], preview: dataUrl });
    };
    image.onerror = reject;
    image.src = url;
  });
}

// ---------------------------------------------------------- voice input (step 20)
// The browser's own recogniser fills the input; the shopper still presses Send. One recogniser at a time: every
// handler first checks it is still the current one, and every element is looked up afresh (the composer is redrawn).
const speechApi = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;
let recognition = null;
const MIC_IDLE_MS = 6000;
const micState = { base: "", idle: 0 };
const MIC_ERRORS = {
  "no-speech": "I'm sorry, I didn't catch that. Please try again.",
  "audio-capture": "I'm sorry, I couldn't find a microphone. You can type instead.",
  network: "I'm sorry, voice input needs an internet connection. You can type instead.",
  "not-allowed": "I'm sorry, this page isn't allowed to use the microphone. You can type instead.",
  "service-not-allowed": "I'm sorry, this page isn't allowed to use the microphone. You can type instead."
};

/** Button, placeholder and the hidden spoken status follow whether a recogniser is listening. */
function showMic(on) {
  const button = document.getElementById("mic"), input = document.getElementById("chat-input");
  if (button) {
    button.classList.toggle("active", on);
    button.setAttribute("aria-pressed", String(on));
    button.setAttribute("aria-label", on ? "Stop listening" : "Speak your message");
    button.title = on ? "Stop listening" : "Speak";
  }
  if (input) input.placeholder = on ? "Listening…" : input.dataset.placeholder ?? input.placeholder;
}
function micStatus(text) { const el = document.getElementById("mic-status"); if (el) el.textContent = text; }

/** Forget the current recogniser (its late events are ignored from now on) and show the mic as off. */
function endMic() {
  recognition = null;
  clearTimeout(micState.idle);
  showMic(false);
  micStatus("Stopped listening");
}

/** Stop listening at once: on a second press, a redraw, a page change, Send, typing, or 6 seconds without new words. */
function stopMic() {
  const r = recognition;
  if (!r) return;
  endMic();
  try { r.abort(); } catch { /* already ended */ }
}

function armMicIdle(r) {
  clearTimeout(micState.idle);
  micState.idle = setTimeout(() => { if (recognition === r) stopMic(); }, MIC_IDLE_MS);
}

function toggleMic() {
  if (recognition) return stopMic();
  const input = document.getElementById("chat-input"), Speech = speechApi();
  if (!input || input.disabled || !Speech) return;
  const r = new Speech();
  r.lang = "en-US"; r.interimResults = true; r.continuous = true;
  const draft = input.value.trimEnd();
  micState.base = draft ? `${draft} ` : "";
  r.onresult = event => {
    if (recognition !== r) return;
    const field = document.getElementById("chat-input");
    if (!field || field.disabled) return stopMic();
    const said = [...event.results].map(result => result[0].transcript.trim()).filter(Boolean).join(" ");
    field.value = micState.base + said;
    autoGrow(field);
    armMicIdle(r);
  };
  r.onerror = event => {
    if (recognition !== r) return;
    endMic();  // the browser's own "end" follows; it finds a different recogniser (or none) and does nothing
    if (MIC_ERRORS[event.error]) toast(MIC_ERRORS[event.error]);
  };
  r.onend = () => {
    if (recognition !== r) return;
    endMic();
    document.getElementById("chat-input")?.focus({ preventScroll: true });
  };
  recognition = r;
  try { r.start(); }
  catch {
    recognition = null;
    showMic(false);
    return toast("I'm sorry, voice input couldn't start. Please try again, or type instead.");
  }
  showMic(true);
  micStatus("Listening");
  armMicIdle(r);
}
const autoGrow = el => { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 150) + "px"; };

// ---------------------------------------------------------- form and drawer
function openForm() {
  const s = state.session, sheet = document.getElementById("sheet");
  sheet.innerHTML = `<form method="dialog" class="sheet-inner" id="sheet-form" data-controls>
    <div class="sheet-head"><h2>Your gift brief</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
    <p class="muted small">Fill in what you can. Anything you've already said in the chat is here. Fields marked private stay on this server and are not shared with the AI model.</p>
    ${state.fields.map(f => controlHtml(f, s.answers)).join("")}
    <div class="sheet-foot"><button class="btn" type="submit">Use these answers</button><button type="button" class="btn ghost" data-action="close-dialog">Cancel</button></div>
  </form>`;
  openDialog(sheet);
  syncControls(sheet);
  for (const group of sheet.querySelectorAll(".chip.group.has-picked")) sheet.querySelector(`[data-panel="${CSS.escape(group.dataset.group)}"]`).hidden = false, group.setAttribute("aria-expanded", "true");
}

async function openDetails(itemId) {
  const s = state.session, drawer = document.getElementById("drawer");
  const rec = s.recommendations ?? state.partial;  // Details work while the list is still coming (step 22)
  const found = rec?.topPick?.product.id === itemId ? { product: rec.topPick.product, reason: rec.topPick.reason, headline: rec.topPick.headline }
    : rec?.alternatives.map(a => ({ product: a.product, reason: a.reason })).find(x => x.product.id === itemId)
    ?? rec?.bundles.flatMap(b => b.items.map(p => ({ product: p, reason: `Part of the bundle "${b.title}". ${b.reason}` }))).find(x => x.product.id === itemId);
  if (!found) return;
  const p = found.product;
  const body = extra => `<div class="sheet-inner">
    <div class="sheet-head"><h2>${esc(shortName(p.name))}</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
    <div class="drawer-pic">${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" referrerpolicy="no-referrer">` : ""}${picFlags(p, found.headline ? currentTheme().ribbon : null, false)}</div>
    <p class="product-name">${esc(p.name)}</p>
    ${ratingHtml(p)}
    ${p.trending ? `<p class="small trend-note">${TREND_ICON}<span>${esc(trendSentence(p.trending))} ${esc(trendSource(p.trending))}</span></p>` : ""}
    <div class="row">${priceHtml(p)}</div>
    <div class="row tags">${badges(p)}</div>
    ${found.headline ? `<p class="headline">${esc(found.headline)}</p>` : ""}
    <p class="reason"><strong>Why this one.</strong> ${esc(found.reason)}</p>
    ${p.description ? `<p class="small">${esc(p.description)}</p>` : ""}
    ${extra}
    <div class="sheet-foot">
      ${boxButton(p, "btn yellow small")}
      <a class="btn ghost small" href="${esc(p.url)}" target="_blank" rel="noreferrer">View at Walmart</a>
      <a class="btn ghost small" href="${esc(p.addToCartUrl)}" target="_blank" rel="noreferrer">Add to cart</a>
    </div>
    ${feedbackHtml(p)}</div>`;
  drawer.innerHTML = body(`<p class="muted small">Loading reviews…</p>`);
  openDialog(drawer);
  try {
    const { reviews } = await api(`/api/sessions/${s.id}/items/${itemId}`);
    if (!drawer.open) return;
    const list = reviews?.reviews?.filter(r => r.text).slice(0, 3) ?? [];
    drawer.innerHTML = body(reviews?.total ? `<div class="reviews"><h3>What customers say</h3><p class="small muted">${reviews.average ?? ""} out of 5 from ${Number(reviews.total).toLocaleString()} reviews</p>
      ${list.map(r => `<blockquote><strong>${"★".repeat(Math.round(r.rating ?? 0))}</strong> ${esc(r.title)}<br><span class="small">${esc(r.text)}</span></blockquote>`).join("")}</div>` : `<p class="muted small">No customer reviews yet.</p>`);
  } catch { /* the drawer is still useful without reviews */ }
}

/** Ask the concierge for new words on the card (or, offline, bring the ready-made card into view). */
function startGreeting() {
  const s = state.session;
  if (state.agent && !s.running) {
    const about = s.choice ? ` to go with ${s.choice.bundle ? "the bundle I chose" : `the ${s.choice.title}`}` : s.recommendations?.topPick ? ` to go with the ${shortName(s.recommendations.topPick.product.name)}` : "";
    if (state.greeting) state.greeting.edited = false;
    return sendMessage({ text: `Please write a short gift message for the card${about}.` });
  }
  if (!state.greeting) state.greeting = newGreeting(s.answers.occasion);
  renderSessionView({ scroll: "greeting-panel" });
}

/** Draw the finished card: picture, words, the From line and the Walmart mark. */
function renderCard() {
  const g = state.greeting;
  return drawCard({ file: cardFile(g), text: document.getElementById("greeting-input").value, from: g.from, textTop: cardTextTop(g), frame: frameByKey(g.frame), sticker: stickerByKey(g.sticker) });
}
const PAPER = "#f4efe6";  // shows around a card inside a thick frame (step 29)
/**
 * The drawing itself, for the card being edited and for the saved cards alike (download, copy, email, saved cards).
 * The card face: picture; a thin border; the sticker set over the whole face; the words, the From line, the mark. With a
 * thick frame (an image border with an opening, step 29) the whole face is drawn smaller inside the opening, on paper,
 * clipped to it, and the frame goes on top. A frame or sticker picture that cannot load is left out (a thick frame that
 * cannot load: the plain card at full size).
 */
async function drawCard({ file, text, from, textTop = CARD.defaultTextTop, frame = null, sticker = null }) {
  const W = CARD.width, H = CARD.height;
  const canvas = Object.assign(document.createElement("canvas"), { width: W, height: H }), c = canvas.getContext("2d");
  const thick = isThickFrame(frame) ? await loadImage(`assets/cards/${frame.file}`).catch(() => null) : null;
  const face = { file, text, from, textTop, frame: isThickFrame(frame) ? null : frame, sticker };
  if (!thick) { await drawCardFace(c, face); return canvas; }
  const f = frameFace(frame.opening);
  c.fillStyle = PAPER; c.fillRect(0, 0, W, H);
  c.save();
  c.beginPath(); c.rect(f.clip.x * W, f.clip.y * H, f.clip.w * W, f.clip.h * H); c.clip();
  c.translate(f.x * W, f.y * H); c.scale(f.w, f.h);
  await drawCardFace(c, face);
  c.restore();
  c.drawImage(thick, 0, 0, W, H);
  return canvas;
}
/** One card face at 1080x1440 on c (already placed and scaled for a thick frame). */
async function drawCardFace(c, { file, text, from, textTop, frame, sticker }) {
  from = (from ?? "").trim();
  const W = CARD.width, H = CARD.height;
  const art = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = `assets/cards/${file}`; });
  c.drawImage(art, 0, 0, W, H);
  // The thin border (step 28) goes over the picture; then the sticker set over the whole face (step 29); both under the words.
  await drawFrame(c, frame, { width: W, height: H }).catch(() => {});
  if (sticker) { const img = await loadImage(`assets/cards/${sticker.file}`).catch(() => null); if (img) c.drawImage(img, 0, 0, W, H); }
  c.fillStyle = "#001e60"; c.textAlign = "center"; c.textBaseline = "middle";
  // The words: in the card's own zone, from its textTop down to above the From line (web/card-layout.js, step 24).
  const layout = cardTextLayout({ text, hasFrom: Boolean(from), textTop, measure: measureCardText, stickers: Boolean(sticker) });
  c.font = cardFontFor(layout.size);
  layout.lines.forEach((line, i) => c.fillText(line, W / 2, layout.top + i * layout.lineHeight + layout.lineHeight / 2));
  if (from) {
    // Step 29: as large as fits its width (narrower beside stickers), 24 at the least; squeezed only past that.
    const line = fromLayoutFor(from, layout.size, sticker);
    c.font = fromFontFor(line.size);
    c.fillText(from, W / 2, H * CARD.fromY, line.maxWidth);
  }
  // The mark: six rounded rays and the wordmark.
  const cx = W / 2 - 70, cy = H * 0.937;
  c.fillStyle = "#ffc220";
  for (let k = 0; k < 6; k++) { c.save(); c.translate(cx, cy); c.rotate((k * Math.PI) / 3); c.beginPath(); c.roundRect(-3.5, -22, 7, 15, 3.5); c.fill(); c.restore(); }
  c.fillStyle = "#0053e2"; c.font = "800 40px 'Segoe UI', Arial, sans-serif"; c.textAlign = "left";
  c.fillText("Walmart", cx + 32, cy + 2);
}
async function downloadGreeting() {
  const canvas = await renderCard();
  Object.assign(document.createElement("a"), { href: canvas.toDataURL("image/png"), download: `gift-card-${state.greeting.card ?? cardArt(state.greeting.occasion)}.png` }).click();
}
/** A saved card ({ card, occasion, text, from }) drawn as on the card editor. */
const drawSaved = c => drawCard({ file: cardFile(c), text: c.text, from: c.from, textTop: cardTextTop(c), frame: frameByKey(c.frame), sticker: stickerByKey(c.sticker) });
/** Put the finished card on the clipboard as a picture. Returns false where the browser does not allow it. */
async function copyCardPicture() {
  try {
    const canvas = await renderCard();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch { return false; }
}

// --------------------------------------------------- preference card page
/** Small pictures of every card design, grouped as in the style list. A tap switches and saves. */
function stylePickerHtml(current) {
  const styles = state.cardStyles.length ? state.cardStyles : [METAL];
  const groups = [...new Set(styles.map(s => s.group))];
  return `<div class="style-picker" role="group" aria-label="Card design">
    <p class="field-label">Card design</p>
    ${groups.map(group => `<div class="style-group">${group ? `<span class="style-group-name">${esc(group)}</span>` : ""}<div class="style-row">
      ${styles.filter(s => s.group === group).map(s => `<button type="button" class="style-swatch ink-${s.ink}" data-action="card-style" data-key="${esc(s.key)}" aria-pressed="${s.key === current}">
        <span class="swatch-art"${styleArt(s)}></span><span class="swatch-name">${esc(s.label)}</span></button>`).join("")}
    </div></div>`).join("")}
  </div>`;
}

/** Show the new design at once, then save it; put the old one back if saving fails. */
async function setCardStyle(key) {
  const r = state.recipient, before = r?.cardStyle, slot = document.getElementById("recipient-card");
  if (!r || !slot || key === before) return;
  const show = style => {
    r.cardStyle = style;
    slot.innerHTML = recipientCard(r, { large: true, link: false });
    if (r.story) state.storyCards[r.story.id] = { id: r.id, cardStyle: style };
    document.querySelectorAll('[data-action="card-style"]').forEach(b => b.setAttribute("aria-pressed", String(b.dataset.key === style)));
  };
  show(key);
  try { await api(`/api/recipients/${r.id}`, { method: "PATCH", body: { cardStyle: key } }); }
  catch (error) { if (state.recipient === r) show(before); throw error; }
}

async function renderRecipient(id) {
  state.session = null;
  const { recipient: r } = await api(`/api/recipients/${id}`);
  state.recipient = r;
  if (r.story && r.hasCard) state.storyCards[r.story.id] = { id: r.id, cardStyle: r.cardStyle };
  if (cardUi.recipient !== r.id) cardUi = { recipient: r.id, open: "likes", detail: null, adding: null, conflict: null, draft: "", fresh: null };
  const pending = r.entries.filter(e => e.status === "pending");
  // The buttons that open a chat take the large card face with them to the chat header (data-face-of, see the click handler).
  const faceOf = ` data-face-of="recipient:${r.id}"`;
  const note = r.story ? `From ${esc(r.story.shopper)}'s story. Play it again whenever you like.` : r.demo ? "A sample card for the demo. Delete it whenever you like." : "";
  app.innerHTML = `
    <div class="page">
    ${backButton()}
    <div class="row spread"><div><p class="eyebrow">Preference card</p><h1>${esc(r.story ? `${r.story.shopper}'s story` : r.name)}</h1>
        ${r.story ? `<p class="card-for">${esc(storyFor(r))}</p>` : ""}${note ? `<p class="muted small">${note}</p>` : ""}</div>
      <div class="row"><a class="btn small" href="#/new?recipient=${r.id}"${faceOf}>Find a gift</a>${r.story ? `<a class="btn ghost small" href="#/new?story=${encodeURIComponent(r.story.id)}"${faceOf}>Play ${esc(r.story.shopper)}'s story</a>` : ""}<a class="btn ghost small" href="#/gifts">All gift chats</a></div></div>
    <div class="row" style="margin-top:18px;align-items:flex-start;gap:24px">
      <div style="flex:1 1 320px;max-width:520px"><div id="recipient-card">${recipientCard(r, { large: true, link: false })}</div>${stylePickerHtml(r.cardStyle)}</div>
      <div class="panel stack" style="flex:1 1 300px">
        <h3>Change this card by asking</h3>
        <p class="muted small">For example: "She's allergic to wool, so avoid it" or "Remove the note about candles".</p>
        <form id="card-chat" class="composer"><textarea id="card-input" rows="1" placeholder="Say what to change" ${state.agent && r.lastSessionId ? "" : "disabled"}></textarea>
          <button class="btn send" type="submit" ${state.agent && r.lastSessionId ? "" : "disabled"}>Send</button></form>
        <p class="muted small" id="card-status">${state.agent ? "" : "The assistant is offline. You can still edit entries by hand below."}</p>
      </div></div>
    ${pending.length ? `<p class="notice warm" style="margin-top:20px">${pending.length} suggestion${pending.length > 1 ? "s are" : " is"} waiting for you: keep or remove.</p>` : ""}
    <div id="card-cells" class="card-cells" style="margin-top:20px">${cardCellsHtml(r)}</div>
    <section class="panel" style="margin-top:20px"><h3>Gift history</h3>
      ${r.gifts.length ? r.gifts.map(g => `<div class="gift-row">${g.image ? `<img src="${esc(g.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
        <div><a href="${esc(g.url)}" target="_blank" rel="noreferrer">${esc(g.title)}</a><div class="muted small">${esc(g.occasion ?? "")} · ${esc(fmtDate(g.date))}${g.price != null ? ` · ${money(g.price)}` : ""}</div></div></div>`).join("")
        : `<p class="muted small" style="margin-top:8px">No gifts recorded yet.</p>`}</section>
    <section class="panel" style="margin-top:20px" id="saved-cards"><h3>Greeting cards</h3>
      ${r.cards.length ? `<ul class="saved-cards">${r.cards.map(c => `<li class="saved-card">
        <img class="saved-card-art" alt="${esc(`${c.occasion} card${c.from ? `, signed ${c.from}` : ""}`)}" data-saved-card="${c.id}">
        <div class="stack-s"><div class="muted small">${esc(c.occasion)} · Saved ${esc(fmtDate(c.date))}</div>
          <div class="row"><button type="button" class="btn ghost small" data-action="saved-card-download" data-card="${c.id}">Download</button><a class="btn ghost small" href="#/s/${c.sessionId}">Open the chat</a></div></div></li>`).join("")}</ul>`
        : `<p class="muted small" style="margin-top:8px">No cards saved yet.</p>`}</section>
    <p style="margin-top:22px"><button type="button" class="btn danger small" data-action="delete-recipient" data-recipient="${r.id}">Delete ${esc(r.name)}'s card and history</button></p>
    </div>`;
  markShown();
  scrollOpenCell();
  // The saved cards are drawn as they were made (picture, words, From line, the mark), then shown small.
  for (const c of r.cards) {
    drawSaved(c).then(canvas => {
      const img = document.querySelector(`[data-saved-card="${c.id}"]`);
      if (img && state.recipient === r) img.src = canvas.toDataURL("image/jpeg", 0.85);
    }).catch(() => {});
  }
}

// ------------------------------------------------------------ the card's five cells (step 31)
// Likes, Avoid, Already has, Dates, Notes as a row of cells; the open one shows its items below as chips. The view comes
// from the server (server/card-view.mjs): joined items, their marks (paused, has one, has it, also in Avoid, conflicts
// with Avoid) and each cell's line. Which cell is open, which chip's panel is open and an Add in progress are kept for
// the visit (cardUi), so a redraw after a change leaves them where they were.
const CELLS = [["likes", "Likes"], ["dislikes", "Avoid"], ["owns", "Already has"], ["dates", "Dates"], ["notes", "Notes"]];
let cardUi = { recipient: null, open: "likes", detail: null, adding: null, conflict: null, draft: "", fresh: null };
const CELL_CHEVRON = '<svg class="cell-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function cellLine(section, s) {
  if (section !== "likes") return esc(s.line);
  if (!s.count) return "None";
  return `${esc(s.line)}${s.paused ? ` · ${s.paused} paused` : ""}${s.toSettle ? ` <span class="cell-warn">· ${s.toSettle} to settle</span>` : ""}`;
}
function markLabels(item) {
  const m = item.marks ?? {}, out = [];
  if (m.paused) out.push(`<span class="mark paused">Paused · ${esc(m.paused)}</span>`);
  if (m.conflict) out.push(`<span class="mark warn">Conflicts with Avoid</span>`);
  if (m.has) out.push(`<span class="mark" title="${esc(m.has.join(", "))}">Has one</span>`);
  if (m.hasIt) out.push(`<span class="mark">Has it</span>`);
  if (m.alsoInAvoid) out.push(`<span class="mark">Also in Avoid</span>`);
  return out.join("");
}
function chipHtml(item, section) {
  const m = item.marks ?? {}, open = cardUi.detail === item.key;
  const cls = ["chip-item", item.pending ? "suggested" : "", m.paused && !m.conflict ? "paused" : "", m.conflict ? "conflict" : "", cardUi.fresh === item.key ? "fresh" : ""].filter(Boolean).join(" ");
  const inline = [
    item.pending ? `<button type="button" class="chip-op" data-action="chip-keep" data-entry="${item.id}">Keep</button><button type="button" class="chip-op" data-action="chip-remove" data-entry="${item.id}">Remove</button>` : "",
    m.paused && !m.conflict && section === "likes" ? `<button type="button" class="chip-op" data-action="chip-resume" data-entry="${item.id}">Resume</button>` : "",
    m.conflict ? `<button type="button" class="chip-op" data-action="chip-pause" data-entry="${item.id}" data-reason="${esc(`You asked to avoid ${m.conflict.phrase}`)}">Pause it</button><button type="button" class="chip-op" data-action="chip-remove" data-entry="${item.id}">Remove it from Likes</button>` : ""
  ].join("");
  return `<li class="${cls}" data-item-key="${esc(item.key)}">
    <button type="button" class="card-chip" data-action="chip-open" data-key="${esc(item.key)}" aria-expanded="${open}" aria-controls="chip-detail">${item.gift ? CHOSEN_BOX : ""}<span class="chip-text">${esc(item.value)}</span>${markLabels(item)}</button>${inline}</li>`;
}
function chipDetailHtml(item, section) {
  const m = item.marks ?? {};
  const lines = item.entries.map(e => `<li>${esc(e.value)} <span class="muted">· ${esc(SOURCE_LABELS[e.source] ?? e.source)} · ${esc(fmtDate(e.date))}${e.status === "pending" ? " · not kept yet" : ""}</span></li>`).join("");
  const dateMonth = section === "dates" && item.dateMonth ? `${(cardUi.view?.summary?.dates?.next?.id === item.id ? cardUi.view.summary.dates.next.iso.slice(0, 4) : serverToday().slice(0, 4))}-${pad2(item.dateMonth)}` : null;
  const actions = [
    section === "likes" ? (m.paused && !m.conflict ? `<button type="button" class="btn ghost small" data-action="chip-resume" data-entry="${item.id}">Resume</button>` : `<button type="button" class="btn ghost small" data-action="chip-pause" data-entry="${item.id}" data-reason="Paused for now">Pause</button>`) : "",
    dateMonth ? `<a class="btn ghost small" href="#/calendar?m=${dateMonth}">Open in calendar</a>` : "",
    `<button type="button" class="btn ghost small" data-action="chip-remove" data-entry="${item.id}">Remove</button>`
  ].join("");
  return `<div class="chip-detail" id="chip-detail"><p class="chip-full">${esc(item.value)}</p>${m.has ? `<p class="small muted">Has one: ${esc(m.has.join(", "))}</p>` : ""}${m.conflict ? `<p class="small cell-warn">Avoid has "${esc(m.conflict.phrase)}".</p>` : ""}
    <ul class="chip-sources small">${lines}</ul><div class="row">${actions}</div></div>`;
}
function addAreaHtml(section) {
  const note = section === "notes";
  if (cardUi.adding !== section) return `<button type="button" class="chip-add" data-action="chip-add" data-section="${section}">+ ${note ? "Add a note" : "Add"}</button>`;
  const c = cardUi.conflict;
  const ask = !c ? "" : c.section === "dislikes"
    ? `<p class="add-conflict" role="alert">Avoid has "${esc(c.conflict.phrase)}". <button type="button" class="linkish" data-action="chip-resolve" data-resolve="remove">Remove it from Avoid</button> · <button type="button" class="linkish" data-action="chip-cancel">Cancel</button></p>`
    : `<p class="add-conflict" role="alert">Likes has "${esc(c.conflict.value)}". <button type="button" class="linkish" data-action="chip-resolve" data-resolve="pause">Pause it</button> (keep the taste, no gifts of this kind for now) · <button type="button" class="linkish" data-action="chip-resolve" data-resolve="remove">Remove it from Likes</button> · <button type="button" class="linkish" data-action="chip-cancel">Cancel</button></p>`;
  return `<form class="chip-add-form" data-section="${section}"><input type="text" maxlength="160" value="${esc(cardUi.draft)}" placeholder="${note ? "Add a note" : "Add"}" aria-label="Add to ${esc(CELLS.find(c2 => c2[0] === section)[1])}"></form>${ask}`;
}
function cellPanelHtml(r, section) {
  const view = r.view, items = view?.sections?.[section] ?? [];
  const detail = items.find(i => i.key === cardUi.detail);
  if (section === "notes") {
    return `<ul class="note-lines">${items.map(i => `<li class="note-line ${i.pending ? "suggested" : ""}" data-item-key="${esc(i.key)}"><span>${esc(i.value)}</span><span class="note-ops">${i.pending ? `<button type="button" class="chip-op" data-action="chip-keep" data-entry="${i.id}">Keep</button>` : ""}<button type="button" class="chip-op" data-action="chip-remove" data-entry="${i.id}">Remove</button></span></li>`).join("")}</ul>
      ${items.length ? "" : '<p class="muted small">Nothing yet</p>'}${addAreaHtml(section)}`;
  }
  return `${items.length ? "" : '<p class="muted small">Nothing yet</p>'}<ul class="chip-list">${items.map(i => chipHtml(i, section)).join("")}<li class="chip-add-slot">${addAreaHtml(section)}</li></ul>
    ${detail ? chipDetailHtml(detail, section) : ""}`;
}
function cardCellsHtml(r) {
  const s = r.view?.summary ?? {};
  cardUi.view = r.view;
  const open = cardUi.open;
  return `<div class="cell-row" role="group" aria-label="Preference card sections">${CELLS.map(([key, label]) => `
      <button type="button" class="card-cell${open === key ? " open" : ""}" id="cell-${key}" data-action="card-cell" data-cell="${key}" aria-expanded="${open === key}" aria-controls="cell-panel">
        <span class="cell-name">${label}${s[key]?.pending ? '<i class="cell-dot" title="A suggestion is waiting"></i><span class="sr"> (a suggestion is waiting)</span>' : ""}</span>${CELL_CHEVRON}
        <span class="cell-line">${cellLine(key, s[key] ?? { line: "None" })}</span></button>`).join("")}</div>
    <div class="cell-panel" id="cell-panel" role="region" ${open ? `aria-labelledby="cell-${open}"` : "hidden"}>${open ? cellPanelHtml(r, open) : ""}</div>`;
}
/** Redraw the cells in place; how: "panel" cross-fades the panel's content, "detail" opens a chip's panel. */
function renderCardCells(how = null) {
  const host = document.getElementById("card-cells"), r = state.recipient;
  if (!host || !r) return;
  host.innerHTML = cardCellsHtml(r);
  scrollOpenCell();
  const input = host.querySelector(".chip-add-form input");
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  if (reduceMotion()) return;
  const panel = host.querySelector(".cell-panel");
  if (how === "panel" && panel && !panel.hidden) panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: ease("enter") });
  if (how === "detail") { const d = host.querySelector(".chip-detail"); if (d) { const h = d.offsetHeight; d.animate([{ height: "0px", opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: 180, easing: ease("enter") }); } }
  const fresh = cardUi.fresh && host.querySelector(`[data-item-key="${CSS.escape(cardUi.fresh)}"]`);
  if (fresh) fresh.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: ease("enter") });
  cardUi.fresh = null;
}
/** On a narrow page the open cell is scrolled into view in its row. */
function scrollOpenCell() {
  const cell = document.querySelector(".card-cell.open"), row = cell?.parentElement;
  if (!cell || row.scrollWidth <= row.clientWidth) return;
  row.scrollTo({ left: cell.offsetLeft - (row.clientWidth - cell.offsetWidth) / 2, behavior: "instant" });
}
/** After a change on the server: the recipient again, the notice and the cells redrawn where they are. */
async function refreshCardCells(how = null) {
  const r0 = state.recipient;
  const { recipient: r } = await api(`/api/recipients/${r0.id}`);
  if (state.recipient !== r0) return;
  state.recipient = r;
  const pending = r.entries.filter(e => e.status === "pending").length;
  const notice = document.querySelector(".page > .notice.warm");
  if (notice && !pending) notice.remove();
  else if (notice) notice.textContent = `${pending} suggestion${pending > 1 ? "s are" : " is"} waiting for you: keep or remove.`;
  const face = document.getElementById("recipient-card");
  if (face) face.innerHTML = recipientCard(r, { large: true, link: false });
  renderCardCells(how);
}
/** A chip that is going: it fades (120 ms), then the change is made. */
async function fadeChip(entryId) {
  const chip = document.querySelector(`#card-cells [data-entry="${entryId}"]`)?.closest(".chip-item, .note-line");
  if (chip && !reduceMotion()) await chip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: ease("exit"), fill: "forwards" }).finished.catch(() => {});
}
async function addCardEntry(section, value, resolve = null) {
  const r = state.recipient;
  const response = await fetch(`/api/recipients/${r.id}/entries`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ section, value, ...(resolve ? { resolve } : {}) }) });
  const body = await response.json().catch(() => ({}));
  if (state.recipient !== r) return;
  if (response.status === 409 && body.code === "CARD_CONFLICT") { cardUi.conflict = { section: body.conflict.section, conflict: body.conflict, value }; cardUi.draft = value; return renderCardCells(); }
  if (!response.ok) return toast(body.message || "I'm sorry, that didn't go through on our side. Please try again.");
  state.recipient = body.recipient;
  const id = body.added?.id ?? body.joined?.id;
  const item = Object.values(body.recipient.view.sections).flat().find(i => i.ids.includes(id));
  cardUi.adding = null; cardUi.conflict = null; cardUi.draft = "";
  cardUi.fresh = body.added ? item?.key ?? null : null;
  if (body.joined) toast(`That's already here, as "${item?.value ?? body.joined.value}".`);
  await refreshCardCells();
}

// The card page's Add field: what is typed survives a redraw; Escape puts the + Add chip back.
document.addEventListener("input", event => { if (event.target.closest?.(".chip-add-form")) cardUi.draft = event.target.value; });
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !event.target.closest?.(".chip-add-form")) return;
  event.preventDefault();
  const section = cardUi.adding;
  cardUi.adding = null; cardUi.conflict = null; cardUi.draft = "";
  renderCardCells();
  document.querySelector(`#card-cells [data-action="chip-add"][data-section="${section}"]`)?.focus();
});

// ------------------------------------------------------------ gift calendar (step 16)
// Holidays, the dates on saved cards (and the shopper's own), and a marker on the day each chat's gift was chosen.
// The season's theme (the nearest holiday within 14 days, or a birthday and the like within 7) dresses the home, the
// calendar, the card pages and My data; chats keep their own occasion's theme.
const CAL_ART = new Set(["everyday", "valentines", "mothers-day", "fathers-day", "thank-you", "christmas", "birthday", "anniversary"]);
const artKeyOf = theme => (CAL_ART.has(theme) ? theme : "everyday");
const pad2 = n => String(n).padStart(2, "0");
const isoAdd = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
const isoDays = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const isoWeekday = iso => new Date(`${iso}T00:00:00Z`).getUTCDay();
const localIso = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** A server time ("2026-12-08 03:04:05", UTC) as the shopper's own local day. */
const localDayOf = text => localIso(new Date(String(text).replace(" ", "T") + (/[zZ]$/.test(text) ? "" : "Z")));
const dayLong = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const dayShort = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const untilText = days => (days === 0 ? "Today" : days === 1 ? "Tomorrow" : days > 1 ? `In ${days} days` : `${-days} day${days === -1 ? "" : "s"} ago`);
const serverToday = () => state.today ?? localIso(new Date());
/** A new gift chat for a date: with its occasion, and its person when it is someone's. */
const chatFor = d => `#/new?${new URLSearchParams({ ...(d.recipientId != null ? { recipient: String(d.recipientId) } : {}), ...(d.occasion ? { occasion: d.occasion } : {}) })}`;
const stamp = (theme, type) => `<img class="stamp" src="assets/calendar/stamp-${esc(artKeyOf(theme))}.png" alt="" data-dot="${esc(type)}">`;
const giftLabel = m => (m.items.length > 1 ? `${m.items.length} gifts for ${m.name}` : `Gift for ${m.name}`);
// Minor holidays (step 21): no artwork, a small muted dot and quiet text. Shown unless More holidays is off (this browser).
const MINOR_DOT = '<i class="minor-dot" aria-hidden="true"></i>';
const moreHolidaysOn = () => localStorage.getItem("gc-more-holidays") !== "0";
const calItemButton = item => `<button type="button" class="cal-item ${item.type}" data-action="cal-open" data-key="${esc(item.key)}">${item.type === "gift" ? CHOSEN_BOX : item.type === "minor" ? MINOR_DOT : stamp(item.theme, item.type)}<span>${esc(item.label)}</span></button>`;
/** What fits in a day's cell: a picture line counts two, a minor holiday's text line one, four in all (as before: two pictures). */
function cellShown(items) {
  const weight = item => (item.type === "minor" ? 1 : 2);
  if (items.reduce((sum, item) => sum + weight(item), 0) <= 4) return items;
  const shown = [];
  let used = 0;
  for (const item of items) { if (used + weight(item) > 4) break; shown.push(item); used += weight(item); }
  return shown;
}

function takeSeason(me) {
  if (!me) return;
  if (me.mail) state.mail = me.mail;  // step 23: { available, connected, email, leftToday }
  state.seasonal = me.seasonal ?? null;
  state.seasonalOn = me.seasonalOn ?? true;
  if (me.today) state.today = me.today;
}
async function refreshSeason() { takeSeason(await api("/api/me")); }
/** The occasion whose theme the season gives (null: the everyday theme). */
const seasonOccasion = () => (state.seasonalOn ? state.seasonal?.occasion ?? null : null);
/** Follow the season again after it may have changed (a date added or removed, the switch), cross-fading. */
function reseason() { applyTheme(location.hash.startsWith("#/calendar") ? calendarOccasion() : seasonOccasion(), { fade: true }); }

// A reminder the shopper closed stays closed until its date has passed: kept in this browser, per account, by kind,
// person (or holiday) and date. Closing it changes nothing else (the theme stays).
const dismissKey = () => `gc-dismissed-${state.user?.id ?? "anon"}-${encodeURIComponent(state.user?.name ?? "")}`;
const noteId = s => `${s.kind}:${s.recipientId ?? s.entryId ?? s.id ?? s.label}:${s.date}`;
function dismissedNotes() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(dismissKey()) ?? "[]"); } catch { /* start again */ }
  const today = serverToday(), kept = (Array.isArray(list) ? list : []).filter(id => String(id).slice(-10) >= today);
  if (kept.length !== list.length) localStorage.setItem(dismissKey(), JSON.stringify(kept));
  return kept;
}
function dismissSeasonNote(note) {
  const s = state.seasonal;
  if (!note || !s) return;
  localStorage.setItem(dismissKey(), JSON.stringify([...new Set([...dismissedNotes(), noteId(s)])]));
  const next = document.querySelector(".start-chat");
  const gone = () => { note.remove(); next?.focus({ preventScroll: true }); };
  if (reduceMotion()) return gone();
  const h = note.offsetHeight;
  note.style.overflow = "hidden";
  note.animate([{ opacity: 1, height: `${h}px`, marginTop: getComputedStyle(note).marginTop, paddingTop: getComputedStyle(note).paddingTop, paddingBottom: getComputedStyle(note).paddingBottom },
    { opacity: 0, height: "0px", marginTop: "0px", paddingTop: "0px", paddingBottom: "0px" }], { duration: 200, easing: ease("exit"), fill: "forwards" }).finished.then(gone, gone);
}

/** The line under the gift home's heading while the season's theme is on. */
function seasonNoteHtml() {
  const s = state.seasonalOn ? state.seasonal : null;
  if (!s || dismissedNotes().includes(noteId(s))) return "";
  const text = s.days === 0 ? `Today is ${s.label}.` : `${s.label} is in ${s.days} day${s.days === 1 ? "" : "s"}.`;
  const personal = s.kind === "personal";
  const action = personal
    ? (s.giftChosenAt ? `<span class="muted">Gift chosen on ${esc(dayShort(localDayOf(s.giftChosenAt)))}.</span>` : `<a class="btn small" href="${esc(chatFor(s))}">Find a gift</a>`)
    : `<a class="btn small" href="${esc(chatFor(s))}">Start a gift chat</a>`;
  return `<div class="season-note">${stamp(s.theme, s.kind)}<p>${esc(text)}</p><div class="row">${action}${personal ? `<a class="more-link" href="#/calendar">Open calendar</a>` : ""}</div>
    <button type="button" class="season-close" data-action="season-dismiss" aria-label="Dismiss">&times;</button></div>`;
}

/** The occasion whose theme goes with a banner (the everyday banner: the default theme). */
const BANNER_OCCASION = { valentines: "Valentine's Day", "mothers-day": "Mother's Day", "fathers-day": "Father's Day", "thank-you": "Thank you", christmas: "Christmas", birthday: "Birthday", anniversary: "Anniversary" };
/** On the calendar the page wears the viewed month's banner theme (the default with the Seasonal theme switch off). */
const calendarOccasion = () => (state.seasonalOn ? BANNER_OCCASION[state.calendar?.bannerKey] ?? null : null);
let calendarSeq = 0;  // only the latest month asked for is drawn

let calendarAsked = null;  // the month last asked for (presses in a row count from it, even before it is drawn)
/** Another month, in place: the address is replaced, not added to, so Back leaves the calendar in one step. */
function goMonth(step, focus) {
  const base = calendarAsked ?? state.calendar?.ym ?? serverToday().slice(0, 7);
  let m = "";
  if (step) { const d = new Date(`${base}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + Number(step)); m = d.toISOString().slice(0, 7); }
  calendarAsked = m || serverToday().slice(0, 7);
  const hash = m ? `#/calendar?m=${m}` : "#/calendar";
  history.replaceState(null, "", hash);
  visited[visited.length - 1] = hash; pageHash = hash;
  return renderCalendar(m, { change: true, focus });
}

async function renderCalendar(month, { change = false, focus = null } = {}) {
  const seq = ++calendarSeq;
  if (!change) calendarAsked = null;  // entered afresh: presses count from the month shown
  const today = serverToday();
  const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? "") ? month : today.slice(0, 7);
  const first = `${ym}-01`, last = isoAdd(`${isoAdd(first, 32).slice(0, 7)}-01`, -1);
  const from = isoAdd(first, -isoWeekday(first)), to = isoAdd(last, 6 - isoWeekday(last));
  const data = await api(`/api/calendar?from=${from}&to=${to}`);
  if (seq !== calendarSeq) return;  // a later month was asked for meanwhile
  takeSeason(data);
  // Everything on the grid, by day (step 21 order): personal dates, major holidays, gift markers (on the day they were
  // chosen here), then the minor holidays (unless More holidays is off).
  const byDay = new Map(), byKey = new Map();
  const put = item => { byKey.set(item.key, item); if (!byDay.has(item.date)) byDay.set(item.date, []); byDay.get(item.date).push(item); };
  const more = moreHolidaysOn();
  for (const h of data.holidays) {
    if (h.minor && !more) continue;
    put({ type: h.minor ? "minor" : "holiday", key: `h:${h.id}:${h.date}`, date: h.date, label: h.name, theme: h.theme, data: h });
  }
  for (const d of data.dates) put({ type: "personal", key: `p:${d.entryId}:${d.date}`, date: d.date, label: d.label, theme: d.theme, data: d });
  for (const m of data.gifts) {
    const date = localDayOf(m.chosenAt);
    if (date >= from && date <= to) put({ type: "gift", key: `g:${m.key}`, date, label: giftLabel(m), data: m });
  }
  const ORDER = ["personal", "holiday", "gift", "minor"];
  for (const list of byDay.values()) list.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
  state.calendar = { ...data, ym, byDay, byKey };
  // The banner: the month's date nearest today (or, for another month, its first); otherwise the everyday one.
  // A minor holiday never picks it (step 21).
  const dated = [...byDay.values()].flat().filter(i => i.type !== "gift" && i.type !== "minor" && i.date.startsWith(ym)).sort((a, b) => a.date.localeCompare(b.date));
  const near = today.startsWith(ym) ? (dated.find(i => i.date >= today) ?? dated.at(-1)) : dated[0];
  const bannerKey = artKeyOf(near?.theme);
  state.calendar.bannerKey = bannerKey;
  const bannerUrl = `assets/calendar/banner-${bannerKey}.jpg`;
  // A new month's banner is decoded before the page changes, so it can fade in over the old one without a gap.
  const oldBanner = change ? document.querySelector(".cal-banner-art") : null;
  if (oldBanner && oldBanner.getAttribute("src") !== bannerUrl) {
    const image = new Image();
    image.src = bannerUrl;
    await Promise.race([image.decode().catch(() => {}), pause(1200)]);
    if (seq !== calendarSeq) return;
  }
  const monthName = new Date(`${first}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const weeks = [];
  for (let day = from; day <= to; day = isoAdd(day, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => isoAdd(day, i)));
  const cell = iso => {
    const items = byDay.get(iso) ?? [], other = !iso.startsWith(ym);
    const shown = cellShown(items);
    const kinds = [...new Set(items.map(i => i.type))];
    return `<td class="cal-cell${other ? " other" : ""}${iso === today ? " is-today" : ""}">
      <button type="button" class="cal-day" data-action="cal-day" data-date="${iso}" aria-label="${esc(dayLong(iso))}${iso === today ? ", today" : ""}${items.length ? `, ${items.length} ${items.length === 1 ? "thing" : "things"}` : ""}">
        <span class="cal-num">${Number(iso.slice(8))}</span>${kinds.length ? `<span class="cal-dots" aria-hidden="true">${kinds.map(k => `<i class="dot-${k}"></i>`).join("")}</span>` : ""}</button>
      ${items.length ? `<div class="cal-items">${shown.map(calItemButton).join("")}${items.length > shown.length ? `<button type="button" class="cal-more" data-action="cal-day" data-date="${iso}">+${items.length - shown.length} more</button>` : ""}</div>` : ""}
    </td>`;
  };
  const coming = data.comingUp.map(c => `<li>${stamp(c.theme, c.type)}<div class="coming-text"><strong>${esc(c.label)}</strong><span class="muted small">${esc(dayShort(c.date))} · ${esc(untilText(c.days))}</span></div>
    <a class="btn ghost small" href="${esc(chatFor(c))}">${c.type === "holiday" ? "Start a gift chat" : "Find a gift"}</a></li>`).join("");
  const previous = oldBanner?.cloneNode();
  app.innerHTML = `
    <div class="page calendar-page">
    ${backButton()}
    <section class="cal-banner"><img class="cal-banner-art" src="${esc(bannerUrl)}" alt="">
      <div class="cal-banner-text"><p class="eyebrow">Gift calendar</p><h1>${esc(monthName)}</h1>
        <div class="row cal-nav"><button type="button" class="btn ghost small" data-action="cal-month" data-step="-1" aria-label="Previous month">${CHEVRON(-1)}</button>
          <button type="button" class="btn ghost small" data-action="cal-month" data-step="1" aria-label="Next month">${CHEVRON(1)}</button>
          <button type="button" class="btn ghost small" data-action="cal-month" data-step="" aria-label="Today">Today</button></div></div></section>
    <div class="cal-layout">
      <div class="cal-main">
        <table class="cal-grid"><caption class="sr">${esc(monthName)}</caption>
          <thead><tr>${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map(d => `<th scope="col" abbr="${d}">${d.slice(0, 3)}</th>`).join("")}</tr></thead>
          <tbody>${weeks.map(w => `<tr>${w.map(cell).join("")}</tr>`).join("")}</tbody></table>
        <section class="cal-day-list" id="cal-day" aria-live="polite" hidden></section>
        <div class="row cal-tools"><button type="button" class="btn ghost small" data-action="cal-add">Add a date</button>
          <label class="check small"><input type="checkbox" id="seasonal-switch" ${data.seasonalOn ? "checked" : ""}> Seasonal theme</label>
          <label class="check small"><input type="checkbox" id="more-holidays" ${more ? "checked" : ""}> More holidays</label>
          <span class="muted small">Your gift home and cards dress up for the nearest date.</span></div>
      </div>
      <aside class="panel cal-aside"><h2>Coming up</h2>
        ${coming ? `<ul class="coming">${coming}</ul>` : `<p class="muted small">Nothing in the next 60 days.</p>`}
        ${data.hasOwn ? "" : `<p class="muted small">Add a birthday or an anniversary and it will show up here.</p>`}
      </aside>
    </div></div>`;
  markShown();
  // The page wears this month's theme (cross-fading when it changes); the new banner fades in over the old one.
  applyTheme(calendarOccasion(), { fade: true });
  const art = app.querySelector(".cal-banner-art");
  if (previous && art && previous.getAttribute("src") !== bannerUrl && !reduceMotion()) {
    previous.classList.add("cal-banner-old");
    art.before(previous);
    art.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: ease("enter") }).finished.then(() => previous.remove(), () => previous.remove());
  }
  if (focus) app.querySelector(`.cal-nav [aria-label="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

/** A day's full list, under the grid (on a phone the grid shows only dots). */
function showCalendarDay(iso) {
  const box = document.getElementById("cal-day"), items = state.calendar?.byDay.get(iso) ?? [];
  if (!box) return;
  document.querySelectorAll(".cal-cell.selected").forEach(c => c.classList.remove("selected"));
  document.querySelector(`.cal-day[data-date="${iso}"]`)?.closest(".cal-cell")?.classList.add("selected");
  box.hidden = false;
  // Step 30: the day's list comes in each time a day is shown or changed.
  if (!reduceMotion()) box.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: ease("enter") });
  box.innerHTML = `<h2>${esc(dayLong(iso))}</h2>${items.length
    ? `<ul>${items.map(item => `<li>${calItemButton(item)}</li>`).join("")}</ul>`
    : `<p class="muted small">Nothing on this day.</p>`}`;
  if (matchMedia("(max-width: 600px)").matches) box.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
}

/** A bundle's items open to their own height and close back (step 30); a second press mid-way turns it round. */
function revealInside(el, open) {
  if (!el) return;
  for (const a of el.getAnimations()) a.cancel();
  el.style.overflow = "";
  if (reduceMotion()) { el.hidden = !open; return; }
  if (open) {
    el.hidden = false;
    const h = el.scrollHeight;
    el.style.overflow = "hidden";
    el.animate([{ height: "0px", opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: 220, easing: ease("enter") })
      .finished.then(() => { el.style.overflow = ""; }, () => {});
  } else {
    const h = el.offsetHeight;
    el.style.overflow = "hidden";
    el.animate([{ height: `${h}px`, opacity: 1 }, { height: "0px", opacity: 0 }], { duration: 150, easing: ease("exit"), fill: "forwards" })
      .finished.then(a => { el.hidden = true; el.style.overflow = ""; a.cancel(); }, () => {});
  }
}
/** A holiday's or a date's small panel; a gift marker's drawer. Both are dialogs: Esc closes, focus goes back. */
function openCalendarItem(key) {
  const item = state.calendar?.byKey.get(key);
  if (!item) return;
  if (item.type === "gift") return openGiftDrawer(item.data);
  const d = item.data, days = isoDays(serverToday(), item.date), panel = document.getElementById("day-panel");
  if (item.type === "minor") {
    // A minor holiday (step 21): its name, the day, how far off, and a new chat (with its occasion when it has one).
    panel.innerHTML = `<div class="cal-panel-inner">
      <div class="sheet-head"><h2>${MINOR_DOT} ${esc(item.label)}</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
      <p>${esc(dayLong(item.date))} · ${esc(untilText(days))}</p>
      <div class="row"><a class="btn small" href="${esc(d.occasion ? chatFor(d) : "#/new")}">Start a gift chat</a></div></div>`;
    return openDialog(panel);
  }
  const personal = item.type === "personal";
  panel.innerHTML = `<div class="cal-panel-inner">
    <div class="sheet-head"><h2>${stamp(item.theme, item.type)} ${esc(item.label)}</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
    <p>${esc(dayLong(item.date))} · ${esc(untilText(days))}</p>
    ${personal && d.recipientId == null ? `<p class="muted small">${esc(d.value)}</p>` : ""}
    <div class="row"><a class="btn small" href="${esc(chatFor(d))}">Find a gift</a>
      ${personal && d.recipientId != null ? `<a class="btn ghost small" href="#/r/${d.recipientId}">Open ${esc(d.name)}'s card</a>` : ""}
      ${personal ? `<button type="button" class="btn ghost small" data-action="cal-remove" data-entry="${d.entryId}">Remove</button>` : ""}</div></div>`;
  openDialog(panel);
}
function openGiftDrawer(m) {
  const drawer = document.getElementById("drawer");
  drawer.innerHTML = `<div class="sheet-inner">
    <div class="sheet-head"><h2>${esc(giftLabel(m))}</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
    <p class="muted">${esc([m.occasion, `chosen ${fmtDate(m.chosenAt)}`].filter(Boolean).join(" · "))}</p>
    <ul class="cal-gift-items">${m.items.map(i => `<li>${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="cal-gift-blank"></span>`}
      <div><a href="${esc(i.url)}" target="_blank" rel="noreferrer">${esc(i.title)}</a></div><strong>${i.price != null ? money(i.price) : ""}</strong></li>`).join("")}</ul>
    ${m.items.length > 1 || m.total ? `<p class="cal-total">Total <strong>${money(m.total)}</strong></p>` : ""}
    ${m.card ? `<div class="saved-card"><img class="saved-card-art" alt="${esc(`${m.card.occasion} card${m.card.from ? `, signed ${m.card.from}` : ""}`)}" data-saved-card="${m.card.id}">
      <div class="muted small">Greeting card · Saved ${esc(fmtDate(m.card.date))}</div></div>` : ""}
    <div class="sheet-foot">${m.sessionId != null ? `<a class="btn small" href="#/s/${m.sessionId}">Open the chat</a>` : ""}
      ${m.hasCard && m.recipientId != null ? `<a class="btn ghost small" href="#/r/${m.recipientId}">Open ${esc(m.name)}'s card</a>` : ""}</div></div>`;
  openDialog(drawer);
  if (m.card) drawSaved(m.card).then(canvas => { const img = drawer.querySelector(`[data-saved-card="${m.card.id}"]`); if (img) img.src = canvas.toDataURL("image/jpeg", 0.85); }).catch(() => {});
}
/** Add a date: a name, its kind, month and day, and whose it is (a saved card, or just the shopper's). */
function openAddDate() {
  const sheet = document.getElementById("sheet"), people = state.calendar?.people ?? [];
  sheet.innerHTML = `<form class="sheet-inner" id="date-form">
    <div class="sheet-head"><h2>Add a date</h2><button type="button" class="icon-btn" data-action="close-dialog" aria-label="Close">&times;</button></div>
    <label class="field-block">Name<input type="text" id="date-label" maxlength="60" required placeholder="Mom's birthday"></label>
    <label class="field-block">Kind<select id="date-kind">${["Birthday", "Anniversary", "Wedding", "Graduation", "Other"].map(k => `<option value="${k.toLowerCase()}">${k}</option>`).join("")}</select></label>
    <div class="row"><label class="field-block">Month<select id="date-month">${MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select></label>
      <label class="field-block">Day<select id="date-day">${Array.from({ length: 31 }, (_, i) => `<option>${i + 1}</option>`).join("")}</select></label></div>
    <label class="field-block">Whose date<select id="date-person"><option value="">Just mine</option>${people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
      <span class="hint">It goes on their preference card under Important dates. Just mine keeps it in My data.</span></label>
    <div class="sheet-foot"><button class="btn" type="submit">Save date</button><button type="button" class="btn ghost" data-action="close-dialog">Cancel</button></div>
  </form>`;
  openDialog(sheet);
  document.getElementById("date-label").focus();
}
async function saveDate(form) {
  const value = id => form.querySelector(`#${id}`).value;
  await api("/api/calendar/dates", { method: "POST", body: { label: value("date-label"), kind: value("date-kind"), month: Number(value("date-month")), day: Number(value("date-day")),
    recipientId: value("date-person") ? Number(value("date-person")) : null } });
  closeDialog(form.closest("dialog"));
  await renderCalendar(state.calendar?.ym);
  reseason();
  toast("Date added.");
}

// ------------------------------------------------------------ my data page
async function renderMyData() {
  state.session = null;
  const [{ entries }, { recipients }, { sessions }] = await Promise.all([api("/api/me/card"), api("/api/recipients"), api("/api/sessions")]);
  rememberStoryCards(recipients);
  app.innerHTML = `
    <div class="page">
    ${backButton()}
    <p class="eyebrow">Your data</p><h1>What we remember</h1>
    <p class="lede">Everything saved for ${esc(state.user.name)} is listed here. You can remove any part of it, or all of it.</p>
    <div class="card-sections" style="margin-top:22px">
      <section class="panel"><h3>My gifting style</h3><ul class="entry-list">${entries.map(e => entryHtml(e)).join("") || `<li class="muted small">Nothing saved. Tick "Remember this" on a card message to save how you write.</li>`}</ul></section>
      <section class="panel"><h3>Preference cards</h3><ul class="entry-list">${recipients.map(r => `<li class="entry"><a href="#/r/${r.id}">${esc(r.name)}</a><span class="muted small">${r.entries.length} entries · ${r.gifts.length} gifts · ${r.cards.length} cards</span></li>`).join("") || `<li class="muted small">None yet.</li>`}</ul></section>
      <section class="panel stack"><h3>Email</h3>
        ${state.mail?.available ? mailLineHtml() : `<p class="muted small">Email isn't set up on this server yet. You can copy or download a card from its panel.</p>`}
        ${state.mail?.available ? `<p class="muted small">When Gmail is connected we keep one thing: a token that can only send mail (it cannot read your mail), sealed on this server. Disconnect at any time; deleting your data disconnects it too. The addresses you send to are never saved.</p>` : ""}</section>
      <section class="panel"><h3>Gift chats</h3><ul class="entry-list">${sessions.map(s => `<li class="entry"><a href="#/s/${s.id}">${esc(s.recipientName || "New gift chat")}${s.occasion ? ` · ${esc(s.occasion)}` : ""}</a>
        <span class="ops"><button type="button" data-action="delete-session" data-session="${s.id}">Delete</button></span></li>`).join("") || `<li class="muted small">None yet.</li>`}</ul></section>
    </div>
    <section class="panel stack" style="margin-top:22px"><h3>Delete everything</h3>
      <p class="muted small">Removes your account, every preference card, gift history and conversation from this server, and disconnects Gmail. This cannot be undone.</p>
      <div><button type="button" class="btn danger" data-action="delete-all">Delete all my data</button></div></section>
    </div>`;
  markShown();
}

// ------------------------------------------------------------------ back
// The pages visited in this tab, so Back can return to the one before. Opened from a link or after a reload, there is
// none, and Back goes up a level instead: a chat, a card or My data to the gift home, the gift home to Walmart's home.
const visited = [];
const BACK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
const backButton = () => `<button type="button" class="back-btn" data-action="back">${BACK_ICON}<span>Back</span></button>`;
function noteVisit() {
  const hash = location.hash || "#/";
  if (visited.at(-2) === hash) visited.pop();       // the browser went back
  else if (visited.at(-1) !== hash) visited.push(hash);
}
function goBack() {
  if (visited.length > 1) return history.back();
  const page = (location.hash.split("/")[1] ?? "").split("?")[0];
  location.hash = page === "gifts" || page === "" ? "#/" : "#/gifts";
}

// ------------------------------------------------------------------ router
// Page changes carry the transitions of step 11: from the Walmart home the unwrap (T1, started by the click, below),
// from the gift home into a chat a circle from what was pressed with the card face flying to the chat header (T2),
// and back again the reverse. A page reports when its first real content is drawn (markShown), so a transition can
// wait for it, and a story waits for its page to finish coming in (pageEntered) before it starts acting.
let pageKind = null;          // landing, signin, home, chat, card, me
let pageHash = "";            // the hash of the page on screen, until the next route
let coverRouting = false;     // the cover is closed and the page changes underneath it
let pendingCoverDrop = false; // a replay from the story's ending takes the cover away as it changes the page
let lastPress = null;         // { x, y, face, at }: the centre of what was last pressed, and the card face it belongs to
let vtActive = false;
let shownNow = null, shownPromise = Promise.resolve(), enteredPromise = Promise.resolve();
const markShown = () => shownNow?.();
const pageEntered = () => enteredPromise;

function kindOf(hash) {
  const page = (String(hash).split("/")[1] ?? "").split("?")[0];
  if (page === "") return "landing";
  if (!state.user) return "signin";
  return { new: "chat", s: "chat", r: "card", me: "me" }[page] ?? "home";
}
function focusHeading() {
  const heading = app.querySelector("h1");
  if (!heading || document.getElementById("wrap-end").contains(document.activeElement)) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}
/** The parts of a page that come in one after another: heading, buttons, each card, Recent; in a chat its bubbles. */
function enterTargets() {
  const chat = app.querySelector(".chat-page");
  if (chat) return [chat.querySelector(".chat-head"), chat.querySelector(".brief-bar"), ...chat.querySelectorAll("#thread > *")];
  const page = app.querySelector(".page, .signin, .wm-body");
  if (!page) return [...app.children];
  return [...page.children].flatMap(child => child.classList.contains("rail") ? [...child.querySelectorAll(".rail-item")] : [child]);
}
/** Bring the page in (it may be waiting under the cover) and say when it has arrived. */
function enterPage(delay = 0) {
  const done = staggerIn(enterTargets().slice(0, 16), { start: delay });
  app.classList.remove("pre-enter");
  focusHeading();
  return done;
}
/** Change the hash and resolve once the new page has drawn its content. */
function go(hash) {
  if (location.hash === hash) { route(); return shownPromise; }
  return new Promise(resolve => {
    window.addEventListener("hashchange", () => resolve(shownPromise), { once: true });
    location.hash = hash;
  });
}

function route() {
  stopMic();
  closeBoxList({ focus: false, instant: true });
  const seq = ++routeSeq;
  noteVisit();
  closeStream();
  const from = pageKind, to = kindOf(location.hash), fromHash = pageHash;
  pageKind = to; pageHash = location.hash;
  const press = lastPress && performance.now() - lastPress.at < 1500 ? lastPress : null;
  lastPress = null;
  // The decision is web/transitions.js pageMode (tested without a browser); a chat opened from a preference card page
  // comes in the same way as from the gift home, and step 30 gives every other change of page the "page" fade.
  const mode = pageMode({ from, to, fromHash, toHash: location.hash, coverRouting, reduced: reduceMotion() });
  // A page fade still running from an earlier route stops here, so the new page is never left invisible.
  pageFadeOut?.cancel(); pageFadeOut = null;
  shownPromise = new Promise(resolve => { shownNow = resolve; });
  const run = () => {
    if (pendingCoverDrop) { pendingCoverDrop = false; dropCover(); }
    return renderRoute(seq, { scrollFirst: mode === "wash" || mode === "back" });
  };
  if ((mode === "wash" || mode === "back") && document.startViewTransition) return viewTransition(mode, run, press, fromHash);
  if (mode === "page") return pageTransition(seq, run);
  const work = run();
  const shown = shownPromise;
  enteredPromise = (async () => {
    await shown;
    if (mode === "short") { app.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: ease("enter") }); await enterPage(0); }
    else if (mode !== "none" && mode !== "cover") {
      await app.animate([{ opacity: 0 }, { opacity: 1 }], { duration: mode === "fade150" ? 150 : 240, easing: ease("enter") }).finished.catch(() => {});
      focusHeading();
    }
  })();
  return work;
}

/**
 * Step 30, mode "page": the page on screen (#app, not the header) fades out in 120 ms, then the new page is drawn and
 * its blocks come in (pageIn: 240 ms each, 40 ms apart, all there after 440 ms), and focus goes to its heading. Another
 * route during the fade cancels it (route() above) and this one never draws.
 */
let pageFadeOut = null;
function pageTransition(seq, run) {
  const out = pageFadeOut = app.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: ease("exit"), fill: "forwards" });
  const shown = shownPromise;
  let drawn = null;
  // The timer is for a page whose animations are not being run (a tab in the background): the new page is never kept
  // waiting for the fade. A route that came in between has moved routeSeq on, so this one then draws nothing.
  const started = Promise.race([out.finished.catch(() => {}), pause(250)]).then(() => { if (seq === routeSeq) drawn = run(); });
  const reveal = () => { if (pageFadeOut === out) pageFadeOut = null; out.cancel(); };
  enteredPromise = (async () => {
    await started;
    if (seq !== routeSeq) return;
    // Hidden until the page has its content; a slow page shows after 300 ms (its "Loading…" line has its own delay).
    const ready = await Promise.race([shown.then(() => true), pause(300).then(() => false)]);
    if (seq !== routeSeq) return;
    if (!ready) { reveal(); await shown; if (seq !== routeSeq) return; }
    const blocks = enterTargets().slice(0, 16);
    const arriving = pageIn(blocks);  // started in the same task as the reveal, so nothing flashes
    reveal();
    await arriving;
    focusHeading();
  })();
  return started.then(() => drawn);
}

/**
 * T2 with the View Transitions API. Into a chat: the new page opens in a circle from the centre of what was pressed
 * (700 ms) while the card face, if it was pressed, flies to the chip in the chat header (520 ms). Back to the gift home:
 * the chat closes in a circle onto the card it came from (420 ms) and the chip flies back; with no card to return to,
 * a 240 ms fade. Without the API the page simply changes.
 */
function viewTransition(mode, run, press, fromHash) {
  const root = document.documentElement;
  let x = innerWidth / 2, y = innerHeight / 2, target = null, work = null, backFace = null;
  const named = [];
  const name = el => { if (el) { el.style.viewTransitionName = "chat-chip"; named.push(el); } };
  if (mode === "wash") {
    if (press) { x = press.x; y = press.y; }
    if (press?.face?.isConnected && kindOf(location.hash) === "chat") name(press.face);
  } else {
    const chip = app.querySelector(".chat-chip"), card = /^#\/r\/(\d+)/.exec(fromHash);
    backFace = chip?.dataset.chip ?? (card ? `recipient:${card[1]}` : null);
    name(chip);
  }
  root.style.setProperty("--vt-x", `${x}px`); root.style.setProperty("--vt-y", `${y}px`);
  root.classList.add(mode === "wash" ? "vt-wash" : "vt-back");
  vtActive = true;
  const transition = document.startViewTransition(async () => {
    work = run();
    await Promise.race([shownPromise, pause(2500)]);
    if (mode === "wash") {
      for (const el of named) el.style.viewTransitionName = "";
      const chip = named.length ? app.querySelector(".chat-chip") : null;
      if (chip) chip.style.viewTransitionName = "chat-chip";
      return;
    }
    const face = backFace && app.querySelector(`[data-face="${CSS.escape(backFace)}"]`);
    if (!face) { root.classList.replace("vt-back", "vt-fade"); return; }
    face.scrollIntoView({ block: "nearest", inline: "center" });
    const r = face.getBoundingClientRect();
    target = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (named.length) face.style.viewTransitionName = "chat-chip";
  });
  let clip = null;
  transition.ready.then(() => {
    // Full size is the distance to the farthest corner, so the whole of the circle's travel is on screen.
    const reach = c => Math.ceil(Math.hypot(Math.max(c.x, innerWidth - c.x), Math.max(c.y, innerHeight - c.y))) + 2;
    const big = c => `circle(${reach(c)}px at ${c.x}px ${c.y}px)`, none = c => `circle(0px at ${c.x}px ${c.y}px)`;
    if (mode === "wash") clip = root.animate({ clipPath: [none({ x, y }), big({ x, y })] }, { duration: 700, easing: ease("enter"), fill: "both", pseudoElement: "::view-transition-new(root)" });
    else if (target) clip = root.animate({ clipPath: [big(target), none(target)] }, { duration: 420, easing: ease("exit"), fill: "both", pseudoElement: "::view-transition-old(root)" });
  }).catch(() => {});
  const cleanup = () => {
    clip?.cancel();  // a filled animation on a pseudo-element would carry over into the next transition
    root.classList.remove("vt-wash", "vt-back", "vt-fade");
    for (const el of document.querySelectorAll("[style*='view-transition-name']")) el.style.viewTransitionName = "";
    vtActive = false;
  };
  transition.finished.then(cleanup, cleanup);
  // The chat's own entrance: header at 0, brief at 60 ms, bubbles 60 ms apart from 300 ms. When the card face is
  // landing in the header, the header stays put.
  enteredPromise = transition.updateCallbackDone.catch(() => {}).then(async () => {
    const chat = app.querySelector(".chat-page");
    if (mode === "wash" && chat) {
      const bubbles = [...chat.querySelectorAll("#thread > *")].slice(0, 12);
      const head = named.length ? [] : [chat.querySelector(".chat-head")];
      await staggerIn([...head, chat.querySelector(".brief-bar"), ...bubbles], { times: [...head.map(() => 0), 60, ...bubbles.map((_, i) => 300 + i * 60)] });
    }
    await transition.finished.catch(() => {});
    focusHeading();
  });
  return transition.updateCallbackDone.catch(() => {}).then(() => work);
}

// ------------------------------------------------------------ QA (step 43)
// A page beside the calendar for the pictures that explain how the prototype works. A picture opens to the whole screen:
// the browser's own full screen where it has one, otherwise a layer over the page. A click, Escape or leaving the page
// closes it.
const QA_PICTURES = [
  { title: "How a product earns the Trending label", src: "assets/qa/trending-mechanism.png",
    note: "The data behind the label, which keywords count, how a product is matched, and what the shopper sees." }
];
function renderQa() {
  app.innerHTML = `<div class="page qa-page">${backButton()}<p class="eyebrow">QA</p><h1 tabindex="-1">How it works</h1>
    <p class="muted">Click a picture to see it on the whole screen.</p>
    <div class="qa-list">${QA_PICTURES.map(p => `<figure class="qa-item">
      <button type="button" class="qa-open" data-action="qa-open" data-src="${esc(p.src)}" data-title="${esc(p.title)}" aria-label="Open on the whole screen: ${esc(p.title)}">
        <img src="${esc(p.src)}" alt="${esc(p.title)}"><span class="qa-zoom">Full screen</span></button>
      <figcaption><strong>${esc(p.title)}</strong><span class="muted small">${esc(p.note)}</span></figcaption></figure>`).join("")}</div></div>`;
}
function openQaPicture(src, title) {
  closeQaPicture();
  const layer = document.createElement("div");
  layer.id = "qa-full"; layer.className = "qa-full"; layer.tabIndex = -1;
  layer.setAttribute("role", "dialog"); layer.setAttribute("aria-modal", "true"); layer.setAttribute("aria-label", title ?? "Picture");
  layer.innerHTML = `<img src="${esc(src)}" alt="${esc(title ?? "")}"><button type="button" class="qa-close" aria-label="Close">×</button>`;
  layer.addEventListener("click", closeQaPicture);
  document.body.append(layer);
  layer.focus();
  try { layer.requestFullscreen?.()?.catch?.(() => {}); } catch { /* the layer alone fills the page */ }
}
function closeQaPicture() {
  const layer = document.getElementById("qa-full");
  if (!layer) return;
  layer.remove();
  if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {});
}
document.addEventListener("keydown", event => { if (event.key === "Escape") closeQaPicture(); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) document.getElementById("qa-full")?.remove(); });

async function renderRoute(seq, { scrollFirst = false } = {}) {
  state.partial = null;
  state.greeting = null; state.attachment = null; state.pendingText = null; state.sending = false; state.openBundles = new Set(); state.playing = null; state.themeOccasion = null;
  currentPack?.stop();  // a gift flying into the box stops with the page it was on
  hideGiftBox();
  for (const dialog of document.querySelectorAll("dialog[open]")) closeDialogNow(dialog);
  closeQaPicture();
  const [, page = "", id] = location.hash.split("/");
  const landing = page === "";
  const settle = () => { if (page !== "s" && !page.startsWith("new")) window.scrollTo(0, 0); };
  if (scrollFirst) settle();
  document.body.classList.toggle("landing", landing);
  renderNav();
  try {
    if (landing) { applyTheme(null); state.session = null; renderLanding(); return; }
    if (!state.user) { applyTheme(null); return renderSignIn(); }
    const params = new URLSearchParams(page.split("?")[1] ?? "");
    if (page.startsWith("new") && params.get("story")) await playStory(params.get("story"), { replaces: params.get("replaces") });
    else if (page.startsWith("new")) {
      const body = {};
      if (params.get("recipient")) body.recipientId = Number(params.get("recipient"));
      if (params.get("occasion")) body.occasion = params.get("occasion");
      const { id: created } = await api("/api/sessions", { method: "POST", body });
      history.replaceState(null, "", `#/s/${created}`); visited[visited.length - 1] = location.hash; pageHash = location.hash;
      state.session = null;
      await loadSession(created);
    }
    else if (page === "s" && id) { if (state.session?.id !== Number(id)) state.session = null; await loadSession(id); }
    // The home, the calendar, the card pages and My data wear the season's theme while it is on (step 16).
    else if (page === "r" && id) { state.session = null; applyTheme(seasonOccasion()); await renderRecipient(id); }
    else if (page === "me") { applyTheme(seasonOccasion()); await renderMyData(); }
    // The calendar wears the viewed month's theme instead (set once the month is known).
    else if (page.split("?")[0] === "calendar") { state.session = null; await renderCalendar(params.get("m")); }
    else if (page === "qa") { applyTheme(seasonOccasion()); state.session = null; renderQa(); }
    else { applyTheme(seasonOccasion()); state.session = null; await renderHome(); }
  } catch (error) {
    if (seq !== routeSeq) return;  // the shopper has already moved on to another page
    app.innerHTML = `<div class="page"><div class="panel"><p>${esc(error.status === 404 ? "I'm sorry, I couldn't find that." : error.message)}</p><p style="margin-top:12px"><a class="btn ghost small" href="#/gifts">Back to your gifts</a></p></div></div>`;
  } finally {
    markShown();  // whatever happened, a transition waiting for this page goes on
    if (!scrollFirst && seq === routeSeq) settle();
  }
}

// ------------------------------------------------------------ transition triggers
// While a transition is moving, clicks are ignored (except on the story ending's own buttons).
document.addEventListener("click", event => {
  if ((coverBusy() || vtActive) && !event.target.closest?.("#wrap-end")) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  // Remember where the press was, and which card face it belongs to, for the circle and the flying card.
  const el = event.target.closest?.("a, button") ?? event.target;
  if (el?.getBoundingClientRect) {
    const r = el.getBoundingClientRect();
    const faceOf = el.closest("[data-face-of]")?.dataset.faceOf;
    const face = el.closest("[data-face]") ?? el.closest(".rail-item")?.querySelector("[data-face]")
      ?? (faceOf ? app.querySelector(`[data-face="${CSS.escape(faceOf)}"]`) : null) ?? null;
    lastPress = { x: r.left + r.width / 2, y: r.top + r.height / 2, face, at: performance.now() };
  }
  // T1: the first way into the concierge in a browser session unwraps; after that the short version (route()).
  const link = event.target.closest?.('a[href="#/gifts"]');
  if (!link || !document.body.classList.contains("landing") || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (reduceMotion() || sessionStorage.getItem("gc-unwrapped")) return;
  event.preventDefault();
  sessionStorage.setItem("gc-unwrapped", "1");
  unwrap({
    pressed: link,
    navigate: () => { app.classList.add("pre-enter"); coverRouting = true; return go("#/gifts").finally(() => { coverRouting = false; }); },
    enter: delay => enterPage(delay)
  }).finally(() => app.classList.remove("pre-enter"));
}, true);

// ------------------------------------------------------------------ events
document.addEventListener("submit", async event => {
  const form = event.target;
  if (form.id === "sheet-form") {
    event.preventDefault();
    const answers = readControls(form);
    if (answers.occasion && answers.occasion !== state.session?.answers?.occasion) noteOccasionOrigin(form);
    closeDialog(document.getElementById("sheet"));
    if (Object.keys(answers).length) sendMessage({ answers });
    return;
  }
  event.preventDefault();
  if (form.id === "signin-form") {
    try { state.user = (await api("/api/login", { method: "POST", body: { identifier: document.getElementById("identifier").value } })).user; await refreshSeason().catch(() => {}); renderNav(); route(); }
    catch (error) { renderSignIn(error.message); }
  } else if (form.id === "wm-search") { const words = document.getElementById("wm-q").value.trim(); if (words) window.open(wmSearch(words), "_blank", "noopener"); }
  else if (form.id === "greeting-email") sendCard();
  else if (form.id === "date-form") { try { await saveDate(form); } catch (error) { toast(error.message); } }
  else if (form.id === "ask-form") sendMessage({ text: document.getElementById("chat-input")?.value.trim() ?? "" });
  else if (form.id === "chat-form") sendMessage({ text: document.getElementById("chat-input").value.trim() });
  else if (form.id === "card-chat") {
    const input = document.getElementById("card-input"), status = document.getElementById("card-status"), r = state.recipient;
    const text = input.value.trim();
    if (!text) return;
    input.disabled = true; status.textContent = "Updating the card…";
    try {
      const { sessionId } = await api(`/api/recipients/${r.id}/chat`, { method: "POST", body: { text } });
      await new Promise(resolve => { const s = new EventSource(`/api/sessions/${sessionId}/events`); s.onmessage = m => { if (JSON.parse(m.data).type === "done") { s.close(); resolve(); } }; });
      await renderRecipient(r.id);
    } catch (error) { status.textContent = error.message; input.disabled = false; }
  } else if (form.classList.contains("chip-add-form")) {
    const value = form.querySelector("input").value.trim();
    if (!value) return;
    await addCardEntry(form.dataset.section, value);
  } else if (form.classList.contains("add-entry")) {
    const input = form.querySelector("input");
    if (!input.value.trim()) return;
    await api(`/api/recipients/${state.recipient.id}/entries`, { method: "POST", body: { section: form.dataset.section, value: input.value } });
    renderRecipient(state.recipient.id);
  }
});

/** Chips and inputs inside a question. Returns true when the click was handled here. */
function handleControlClick(target) {
  const scope = target.closest("[data-controls]");
  if (!scope) return false;
  const field = target.closest("[data-field]");
  if (target.matches("[data-choice]")) {
    const was = target.getAttribute("aria-pressed") === "true";
    field.querySelectorAll("[data-choice]").forEach(c => c.setAttribute("aria-pressed", "false"));
    target.setAttribute("aria-pressed", String(!was));
    syncControls(scope);
    // A question with a single set of choices sends as soon as one is picked.
    const visible = [...scope.querySelectorAll("[data-field]")].filter(el => !el.hidden);
    if (scope.id === "ask-form" && !was && visible.length === 1) scope.requestSubmit();
  } else if (target.matches("[data-group]")) {
    const panel = field.querySelector(`[data-panel="${CSS.escape(target.dataset.group)}"]`), open = panel.hidden;
    field.querySelectorAll("[data-panel]").forEach(p => { p.hidden = true; });
    field.querySelectorAll("[data-group]").forEach(g => g.setAttribute("aria-expanded", "false"));
    panel.hidden = !open; target.setAttribute("aria-expanded", String(open));
  } else if (target.matches("[data-interest]")) {
    target.setAttribute("aria-pressed", String(target.getAttribute("aria-pressed") !== "true"));
    const panel = target.closest("[data-panel]");
    if (panel) field.querySelector(`[data-group="${CSS.escape(panel.dataset.panel)}"]`).classList.toggle("has-picked", Boolean(panel.querySelector('[aria-pressed="true"]')));
  } else if (target.matches("[data-set]")) {
    field.querySelectorAll("[data-set]").forEach(c => c.setAttribute("aria-pressed", "false"));
    target.setAttribute("aria-pressed", "true");
    field.querySelector("[data-input]").value = target.dataset.set;
  } else if (target.matches("[data-date]")) {
    const was = target.getAttribute("aria-pressed") === "true";
    field.querySelectorAll("[data-date]").forEach(c => c.setAttribute("aria-pressed", "false"));
    target.setAttribute("aria-pressed", String(!was));
    const picked = !was && /^\d{4}-(\d{2})-(\d{2})$/.exec(target.dataset.date);
    field.querySelector("[data-month]").value = picked ? String(Number(picked[1])) : "";
    field.querySelector("[data-day]").value = picked ? String(Number(picked[2])) : "";
  } else return false;
  return true;
}

/** Choose a gift (or a bundle). The card is made at once. A story choosing its own gift says so: no Claude for that. */
async function chooseGift(body, { scripted = false, scroll = "card-draft" } = {}) {
  const s = state.session;
  const { session } = await api(`/api/sessions/${s.id}/choose`, { method: "POST", body: { ...body, ...(scripted ? { scripted: true } : {}) } });
  if (state.session?.id !== s.id) return;
  for (const dialog of document.querySelectorAll("dialog[open]")) closeDialogNow(dialog);
  // Step 18: the gift flies into the corner gift box (not with reduced motion, nor when a story is skipping).
  const flights = packFlights(body);
  const fly = !reduceMotion() && !(scripted && storySkip) && scroll !== false && !document.getElementById("gift-box-wrap").hidden;
  adoptSession(session);
  ensureGreeting();
  const said = () => toast("Lovely choice! Your card is ready below.");
  if (!fly) {
    renderSessionView({ scroll });
    said();
    if (session.running) listen(s.id);
    return;
  }
  // The page is redrawn where it is, the box still open: the "You chose …" line and the card come in as it closes. With
  // the assistant online its progress shows only after that.
  const running = session.running;
  session.running = false;
  state.packing = true;
  renderSessionView({ scroll: false });
  const parts = ["card-draft", "greeting-panel"].map(id => document.getElementById(id)).filter(Boolean);
  for (const el of parts) el.classList.add("pack-wait");
  // Where the page settles: the "You chose …" line near the top, the card below it.
  const settleTop = () => {
    const line = document.getElementById("card-draft") ?? document.getElementById("greeting-panel");
    if (!line) return scrollY;
    const max = document.documentElement.scrollHeight - innerHeight;
    return Math.max(0, Math.min(max, scrollY + line.getBoundingClientRect().top - 90));
  };
  let revealed = false;
  const reveal = smooth => {
    if (revealed) return;
    revealed = true;
    for (const el of parts) el.classList.remove("pack-wait");
    if (smooth) staggerIn(parts);
    window.scrollTo({ top: settleTop(), behavior: smooth ? "smooth" : "instant" });
  };
  const name = rawName() && !rawName().startsWith("My ") ? rawName() : "";
  currentPack = packIntoBox({
    box: document.getElementById("gift-box"), items: flights,
    open: () => setGiftBox("open"), close: () => setGiftBox("closed"),
    closed: () => reveal(true),
    caption: () => { const words = document.getElementById("gift-box-words"); words.textContent = name ? `Packed for ${name}` : "Packed and ready"; return words; }
  });
  // A story's own Skip ends it at once too.
  const watch = setInterval(() => { if (scripted && storySkip) currentPack?.finish(); }, 50);
  const how = await currentPack.done;
  clearInterval(watch);
  currentPack = null; state.packing = false;
  if (how.stopped || state.session?.id !== s.id) return;
  if (how.finished) reveal(false);
  // The toast waits until "Packed for …" beside the box has gone, so the two never cover each other on a phone.
  if (how.finished) said(); else setTimeout(() => { if (state.session?.id === s.id) said(); }, 2000);
  if (running) {
    session.running = true;
    renderSessionView({ scroll: false });
    listen(s.id);
  }
}

// ---------------------------------------------------------------- the gift box (step 18)
// At the bottom right of a chat once there are picks: open (box-open.png) until a gift is chosen, then closed
// (box-closed.png) with the number of gifts. A missing picture falls back to the small box drawn in code.
let boxSession = null;  // the chat the box was last drawn for, so it only rises into view when picks arrive in that chat
function setGiftBox(which) {
  const box = document.getElementById("gift-box"), s = state.session;
  if (!box) return;
  // Step 26: the count shows as soon as a gift is in (the box stays open until Save closes it).
  const n = s?.box?.items?.length ?? s?.choice?.itemIds?.length ?? 0, name = rawName() && !rawName().startsWith("My ") ? rawName() : "";
  const closed = which === "closed" && n > 0;
  box.dataset.state = closed ? "closed" : "open";
  const art = box.querySelector(".gift-box-art");
  if (art?.tagName === "IMG") art.src = `assets/giftbox/box-${closed ? "closed" : "open"}.png`;
  const count = box.querySelector(".gift-box-count");
  count.textContent = String(n);
  count.hidden = n === 0;
  const gifts = `${n} gift${n === 1 ? "" : "s"}${name ? ` for ${name}` : ""}`;
  box.setAttribute("aria-label", !n ? "Gift box, empty" : closed ? `Gift box, ${gifts}, saved` : `Gift box, ${gifts}, not saved yet`);
}
/** Keep the box above the message box (16 px clear of its top edge). */
function placeGiftBox() {
  const wrap = document.getElementById("gift-box-wrap");
  if (!wrap || wrap.hidden) return;
  // Step 38 (D6): on a phone the box sits above the whole bottom block, quick replies included.
  const field = app.querySelector(onPhone() ? ".composer-wrap" : ".composer-wrap .composer");
  const top = field ? field.getBoundingClientRect().top : innerHeight;
  wrap.style.bottom = `${Math.max(12, Math.round(innerHeight - Math.min(top, innerHeight) + 16))}px`;
  placeBoxList();
}
function syncGiftBox() {
  const wrap = document.getElementById("gift-box-wrap"), s = state.session;
  if (!wrap) return;
  const show = Boolean(s?.recommendations) && Boolean(app.querySelector(".chat-page"));
  if (!show) { closeBoxList({ focus: false, instant: true }); wrap.hidden = true; boxSession = s?.id ?? null; return; }
  if (!state.packing) setGiftBox(s.box ? (s.box.saved ? "closed" : "open") : s.choice ? "closed" : "open");
  else closeBoxList({ focus: false, instant: true });
  const rising = wrap.hidden && boxSession === s.id && !reduceMotion();
  wrap.hidden = false;
  boxSession = s.id;
  placeGiftBox();
  refreshBoxList();
  if (rising) wrap.animate([{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: ease("pop") });
}
function hideGiftBox() {
  closeBoxList({ focus: false, instant: true });
  const wrap = document.getElementById("gift-box-wrap");
  if (wrap) wrap.hidden = true;
  const words = document.getElementById("gift-box-words");
  if (words) words.hidden = true;
  boxSession = null;
}
// ---------------------------------------------------------------- the box's list (step 21)
// Pressing the box opens a short list of what is in it, to its left (bottom edges level, 12 px apart). Pressing it again,
// a press outside or Esc closes it. Built from the chat already on the page: no request of its own.
function pressGiftBox() {
  const list = document.getElementById("gift-box-list");
  if (!list.hidden && !list.dataset.closing) return closeBoxList();
  if (state.packing) return;  // the gift is still flying in: nothing opens until it has landed
  openBoxList();
}
/** The gifts in the box (step 26), as the server keeps them: added and not yet saved, or saved. */
function boxItems() {
  const s = state.session;
  return (s?.box?.items ?? []).map(i => ({ id: String(i.itemId), name: shortName(i.title ?? "A gift"), price: i.price ?? null, image: i.image ?? null }));
}
const TICK = `<svg class="tick" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CHECKOUT_NOTE = "Demo checkout: no order is placed and nothing is charged.";
/** "Total $64.20 of your $75 budget", or (over, which is the shopper's own choice) "Total $79.20, $4.20 over your $75 budget". */
function boxTotalHtml(box) {
  const budget = Number(box.budget ?? state.session?.answers?.budget) || null, total = Number(box.total) || 0;
  if (!budget) return `<p class="gbl-total">Total ${money(total)}</p>`;
  const over = Math.round((total - budget) * 100) / 100;
  return over > 0 ? `<p class="gbl-total over">Total ${money(total)}, ${money(over)} over your ${shortMoney(budget)} budget</p>`
    : `<p class="gbl-total">Total ${money(total)} of your ${shortMoney(budget)} budget</p>`;
}
function boxListHtml() {
  const s = state.session, box = s?.box ?? { items: [] }, items = boxItems();
  const name = rawName() && !rawName().startsWith("My ") ? rawName() : "";
  const head = `<div class="gbl-head"><h2>Your gift box</h2>${name ? `<p class="muted small">For ${esc(name)}</p>` : ""}</div>`;
  if (!items.length) return `${head}<p class="gbl-empty">Your gift box is empty. Add a gift to begin.</p>`;
  const fixed = Boolean(box.checkedOutAt), editing = state.boxEditing === s.id, editable = !fixed && (!box.saved || editing);
  const busy = s.running || state.sending;
  const rows = items.map(i => `<li data-item="${esc(i.id)}">${i.image ? `<img src="${esc(i.image)}" alt="" referrerpolicy="no-referrer">` : `<span class="gbl-blank"></span>`}<span class="gbl-name" title="${esc(i.name)}">${esc(i.name)}</span><strong>${i.price != null ? money(i.price) : ""}</strong>${editable
    ? `<button type="button" class="gbl-remove" data-action="box-remove" data-item="${esc(i.id)}" aria-label="Remove ${esc(i.name)}" title="Remove ${esc(i.name)}">&times;</button>` : ""}</li>`).join("");
  const note = `<p class="gbl-note">${CHECKOUT_NOTE}</p>`;
  const actions = fixed
    ? `<p class="gbl-checked">${TICK}<strong>Checked out</strong></p>${note}`
    : box.saved && !editing
      ? `<div class="gbl-actions"><button type="button" class="linkish" data-action="box-change">Change gifts</button><button type="button" class="btn yellow small" data-action="box-checkout" ${busy ? "disabled" : ""}>Check out</button></div>${note}`
      : `<div class="gbl-actions"><button type="button" class="btn small" data-action="box-save" ${busy ? "disabled" : ""}>Save</button><button type="button" class="btn yellow small" data-action="box-checkout" ${busy ? "disabled" : ""}>Check out</button></div>${note}`;
  return `${head}<ul class="gbl-items">${rows}</ul>${boxTotalHtml(box)}${actions}
    ${box.saved ? `<button type="button" class="linkish gbl-see" data-action="box-see-card">See the card</button>` : ""}`;
}
/** The slim bar under the results (step 26): "3 gifts in your box · $64.20  [Save]", while the box holds unsaved gifts. */
function boxBarHtml() {
  const s = state.session, box = s?.box, n = box?.items?.length ?? 0;
  const show = n > 0 && !box.saved && !box.checkedOutAt && Boolean(s.recommendations);
  return `<div id="box-bar" class="box-bar" ${show ? "" : "hidden"}><span><strong>${n} gift${n === 1 ? "" : "s"} in your box</strong> · ${money(box?.total ?? 0)}</span>
    <button type="button" class="btn small" data-action="box-save" ${s?.running || state.sending ? "disabled" : ""}>Save</button></div>`;
}
/** A changed box: the buttons on the picks, the bar and the corner box follow it in place (nothing else is redrawn). */
function adoptBox(box) {
  const s = state.session;
  s.box = box;
  for (const b of document.querySelectorAll('[data-action="choose"][data-item]')) {
    const inside = inBox(b.dataset.item);
    b.classList.toggle("in-box", inside);
    b.setAttribute("aria-pressed", String(inside));
    b.textContent = inside ? "In your box" : "Add to gift box";
    if (inside) b.title = "Press again to take it out of the box"; else b.removeAttribute("title");
  }
  for (const b of document.querySelectorAll('#results-live [data-action="choose-bundle"][data-bundle]')) {
    const bundle = s.recommendations?.bundles?.[Number(b.dataset.bundle)], inside = Boolean(bundle && bundleChosen(bundle));
    b.disabled = inside || boxFixedNow();
    b.textContent = inside ? "In your box" : "Choose this bundle";
  }
  const bar = document.getElementById("box-bar");
  if (bar) bar.outerHTML = boxBarHtml();
  if (!state.packing) setGiftBox(box.saved ? "closed" : "open");
  refreshBoxList();
}
/** Pictures fly into the open box; it stays open and counts them. */
function flyIntoBox(flights) {
  const wrap = document.getElementById("gift-box-wrap"), box = document.getElementById("gift-box");
  if (reduceMotion() || !wrap || wrap.hidden || !flights.length) return;
  currentPack?.finish();
  const pack = currentPack = packIntoBox({ box, items: flights, open: () => setGiftBox("open"), close: () => setGiftBox("open"), closed: null,
    caption: () => { const words = document.getElementById("gift-box-words"); words.textContent = "Added to your box"; return words; } });
  pack.done.then(() => { if (currentPack === pack) currentPack = null; });
}
async function toggleBoxItem(itemId, button) {
  const s = state.session;
  if (boxFixedNow()) return;
  if (inBox(itemId)) return removeFromBox(itemId);
  const flights = packFlights({ itemId }, button);
  const { box } = await api(`/api/sessions/${s.id}/box`, { method: "POST", body: { itemId } });
  if (state.session?.id !== s.id) return;
  if (button?.closest("dialog")) closeDialog(button.closest("dialog"));
  adoptBox(box);
  flyIntoBox(flights);
}
async function addBundleToBox(index, button) {
  const s = state.session;
  if (boxFixedNow()) return;
  const flights = packFlights({ bundleIndex: index }, button);
  const { box } = await api(`/api/sessions/${s.id}/box`, { method: "POST", body: { bundleIndex: index } });
  if (state.session?.id !== s.id) return;
  adoptBox(box);
  flyIntoBox(flights);
}
async function removeFromBox(itemId) {
  const s = state.session;
  const { box } = await api(`/api/sessions/${s.id}/box/${encodeURIComponent(itemId)}`, { method: "DELETE" });
  if (state.session?.id !== s.id) return;
  adoptBox(box);
  // Focus stays in the list when the remove button it was on has gone.
  const list = document.getElementById("gift-box-list");
  if (list && !list.hidden && !list.contains(document.activeElement)) list.focus({ preventScroll: true });
}
/** After Save or Check out: the box closes, and the card stage comes in with "You chose …". */
function afterSave(session, message) {
  adoptSession(session);
  ensureGreeting();
  state.boxEditing = null;
  renderSessionView({ scroll: "card-draft" });
  const box = document.getElementById("gift-box");
  if (box && !reduceMotion()) box.animate([{ transform: "scale(0.9)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }], { duration: 320, easing: ease("pop") });
  toast(message);
  if (session.running) listen(session.id);
}
async function saveBox() {
  const s = state.session;
  if (s.running || state.sending) return;
  if (!s.box?.items?.length) return toast("I'm sorry, the box is empty, so there's nothing to save yet. Add a gift to begin.");
  const { session } = await api(`/api/sessions/${s.id}/box/save`, { method: "POST", body: {} });
  if (state.session?.id !== s.id) return;
  closeBoxList({ focus: false });
  afterSave(session, "Lovely choice! Your card is ready below.");
}
async function checkoutBox() {
  const s = state.session;
  if (s.running || state.sending || boxFixedNow()) return;
  const { session } = await api(`/api/sessions/${s.id}/checkout`, { method: "POST", body: {} });
  if (state.session?.id !== s.id) return;
  afterSave(session, "Checked out. Now for the card.");
}
function openBoxList() {
  const list = document.getElementById("gift-box-list"), box = document.getElementById("gift-box");
  if (document.getElementById("gift-box-wrap").hidden) return;
  // On its way out (step 30): the exit stops and the list shows again.
  for (const a of list.getAnimations()) a.cancel();
  delete list.dataset.closing;
  list.innerHTML = list.dataset.html = boxListHtml();
  list.hidden = false;
  box.setAttribute("aria-expanded", "true");
  placeBoxList();
  if (!reduceMotion()) list.animate([{ opacity: 0, transform: "translateX(8px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: ease("enter") });
  list.focus({ preventScroll: true });
}
/**
 * Close the list. Focus goes back to the box (Esc, the box, See the card), but not after a press elsewhere (focus is
 * where the shopper pressed) or when the page itself moves on (leaving the chat, the wrap-up: they place focus).
 */
function closeBoxList({ focus = true, instant = false } = {}) {
  const list = document.getElementById("gift-box-list"), box = document.getElementById("gift-box");
  if (!list || list.hidden) return;
  const finish = () => {
    for (const a of list.getAnimations()) a.cancel();
    delete list.dataset.closing;
    list.hidden = true;
    list.innerHTML = "";
    delete list.dataset.html;
  };
  box?.setAttribute("aria-expanded", "false");
  if (focus) box?.focus({ preventScroll: true });
  // Step 30: closed in place it leaves in 120 ms; a page change (instant) or reduced motion closes it at once.
  if (instant || reduceMotion()) return finish();
  if (list.dataset.closing) return;
  list.dataset.closing = "1";
  for (const a of list.getAnimations()) a.cancel();
  const out = list.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(8px)" }], { duration: 120, easing: ease("exit"), fill: "forwards" });
  out.finished.then(() => { if (list.dataset.closing) finish(); }, () => {});
}
/** Left of the box, its bottom edge level with the box's, 12 px apart; never taller than the room above. */
function placeBoxList() {
  const list = document.getElementById("gift-box-list"), box = document.getElementById("gift-box");
  if (!list || list.hidden || !box) return;
  const r = box.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  list.style.right = `${Math.round(vw - r.left + 12)}px`;
  list.style.bottom = `${Math.round(vh - r.bottom)}px`;
  list.style.width = `${Math.round(Math.min(280, vw - r.width - 36))}px`;
  list.style.maxHeight = `${Math.round(Math.min(420, r.bottom - 12))}px`;
}
/** A changed choice (or a replay) shows at once in an open list; focus stays where it was. */
function refreshBoxList() {
  const list = document.getElementById("gift-box-list");
  if (!list || list.hidden) return;
  const html = boxListHtml();
  if (list.dataset.html === html) return placeBoxList();
  const hadFocus = list.contains(document.activeElement);
  list.innerHTML = html;
  list.dataset.html = html;
  placeBoxList();
  if (hadFocus) list.focus({ preventScroll: true });
}
function seeTheCard() {
  closeBoxList();
  const line = document.getElementById("card-draft");
  if (line) window.scrollTo({ top: Math.max(0, scrollY + line.getBoundingClientRect().top - 90), behavior: reduceMotion() ? "instant" : "smooth" });
}
// A press outside closes it; Esc closes it; Tab stays inside while it is open.
document.addEventListener("pointerdown", event => {
  const list = document.getElementById("gift-box-list");
  if (list.hidden || list.contains(event.target) || event.target.closest?.("#gift-box")) return;
  closeBoxList({ focus: false });
}, true);
document.addEventListener("keydown", event => {
  const list = document.getElementById("gift-box-list");
  if (list.hidden || list.dataset.closing) return;
  if (event.key === "Escape") { event.preventDefault(); closeBoxList(); return; }
  if (event.key !== "Tab") return;
  const stops = [list, ...list.querySelectorAll("button, a[href], input, [tabindex]:not([tabindex='-1'])")];
  const at = stops.indexOf(document.activeElement);
  event.preventDefault();
  stops[(at < 0 ? 0 : at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length].focus({ preventScroll: true });
}, true);
addEventListener("resize", () => placeGiftBox(), { passive: true });
let trendPop = null, trendPopFlag = null;
function closeTrendPop() { trendPop?.remove(); trendPop = null; trendPopFlag = null; }
function openTrendPop(flag) {
  closeTrendPop();
  const pop = document.createElement("div");
  pop.className = "trend-pop";
  pop.setAttribute("role", "tooltip");
  pop.textContent = flag.dataset.tip;
  document.body.appendChild(pop);
  const r = flag.getBoundingClientRect(), margin = 12;
  const width = Math.min(300, innerWidth - 2 * margin);
  pop.style.width = `${width}px`;
  const left = Math.max(margin, Math.min(r.left, innerWidth - margin - width));
  const h = pop.offsetHeight;
  // Clear of the sticky header above and the sticky composer below.
  const top = Math.max(document.querySelector(".site-header, .wm-top")?.getBoundingClientRect().bottom ?? 0, 0) + 8;
  const bottom = Math.min(document.querySelector(".composer-wrap")?.getBoundingClientRect().top ?? innerHeight, innerHeight) - 8;
  let y = r.bottom + 6;
  if (y + h > bottom) y = r.top - 6 - h;
  y = Math.max(top, Math.min(y, bottom - h));
  Object.assign(pop.style, { left: `${left}px`, top: `${y}px` });
  trendPop = pop; trendPopFlag = flag;
}
document.addEventListener("click", event => {
  if (!onPhone()) { if (trendPop) closeTrendPop(); return; }
  const flag = event.target.closest?.(".flag.trend[data-tip]");
  if (flag) {
    event.preventDefault(); event.stopImmediatePropagation();
    if (trendPopFlag === flag) closeTrendPop(); else openTrendPop(flag);
    return;
  }
  if (trendPop && !event.target.closest?.(".trend-pop")) closeTrendPop();
}, true);
addEventListener("scroll", () => { if (trendPop) closeTrendPop(); }, { passive: true });
addEventListener("hashchange", closeTrendPop);
addEventListener("resize", () => { if (trendPop) closeTrendPop(); }, { passive: true });
// ---- step 36: moving a strip. Native scrolling does touch, trackpads and Shift + wheel. A mouse press and drag moves it;
// a drag of more than 6 px selects nothing (the click that ends it is dropped); a press without movement selects. Touch
// pointers are left to the browser. Arrows move by one view; with reduced motion, at once.
let stripDrag = null, stripClickDropped = false;
document.addEventListener("pointerdown", event => {
  const track = event.target.closest?.(".strip-track");
  if (!track || event.pointerType !== "mouse" || event.button !== 0) return;
  stripDrag = { track, x: event.clientX, left: track.scrollLeft, moved: false };
});
addEventListener("pointermove", event => {
  if (!stripDrag || event.pointerType !== "mouse") return;
  const dx = event.clientX - stripDrag.x;
  if (!stripDrag.moved && Math.abs(dx) > 6) { stripDrag.moved = true; stripDrag.track.classList.add("dragging"); }
  if (stripDrag.moved) { stripDrag.track.scrollLeft = stripDrag.left - dx; event.preventDefault(); }
});
const endStripDrag = () => {
  if (!stripDrag) return;
  if (stripDrag.moved) {
    stripClickDropped = true;
    setTimeout(() => { stripClickDropped = false; }, 0);  // the click, if any, comes before this
    stripDrag.track.classList.remove("dragging");  // scroll snap takes the strip to the nearest item
  }
  stripDrag = null;
};
addEventListener("pointerup", endStripDrag);
addEventListener("pointercancel", endStripDrag);
document.addEventListener("click", event => {
  if (stripClickDropped && event.target.closest?.(".strip")) { event.preventDefault(); event.stopImmediatePropagation(); stripClickDropped = false; }
}, true);
document.addEventListener("dragstart", event => { if (event.target.closest?.(".strip-track")) event.preventDefault(); });
document.addEventListener("click", event => {
  const arrow = event.target.closest?.("[data-strip-arrow]");
  if (!arrow) return;
  const track = arrow.closest(".strip").querySelector(".strip-track");
  track.scrollBy({ left: Number(arrow.dataset.stripArrow) * stripView(track), behavior: reduceMotion() ? "instant" : "smooth" });
});
// Its arrows and fades follow its place.
document.addEventListener("scroll", event => { if (event.target.classList?.contains("strip-track")) updateStrip(event.target.parentElement); }, true);
addEventListener("resize", () => document.querySelectorAll("#greeting-panel .strip").forEach(updateStrip), { passive: true });
addEventListener("scroll", () => placeGiftBox(), { passive: true });

let currentPack = null;  // the gift flying into the box (step 18), so leaving the page can stop it
/**
 * The pictures that fly into the box: each chosen product's thumbnail from where it shows on the chosen card (at most
 * five; more travel with the fifth). One that cannot be seen there (a closed bundle) sets off from the card's centre.
 */
function packFlights(body, pressed = null) {
  const rec = state.session?.recommendations;
  if (!rec) return [];
  let products = [], button = null;
  // The button pressed, when it is on the results (a press in the details drawer flies from the gift's own card).
  const own = pressed && pressed.closest?.("#results-live") ? pressed : null;
  if (body.bundleIndex != null) {
    // Only the items not already in the box fly (step 26).
    products = (rec.bundles?.[body.bundleIndex]?.items ?? []).filter(p => !inBox(p.id) || !state.session.box);
    button = own ?? document.querySelector(`#results-live [data-action="choose-bundle"][data-bundle="${Number(body.bundleIndex)}"]`);
  } else {
    const id = String(body.itemId);
    products = [rec.topPick?.product, ...(rec.alternatives ?? []).map(a => a.product), ...(rec.bundles ?? []).flatMap(b => b.items)].filter(p => p && String(p.id) === id).slice(0, 1);
    button = own ?? document.querySelector(`#results-live [data-action="choose"][data-item="${CSS.escape(id)}"]`);
  }
  const card = button?.closest(".top-choice, .bundle-card, .alt-row, .door") ?? null;
  const c = card?.getBoundingClientRect();
  const middle = c && c.width ? { x: c.left + c.width / 2, y: c.top + c.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
  const pictures = card ? [...card.querySelectorAll("img")] : [];
  return products.slice(0, 5).map(p => {
    const src = p.thumbnail || p.image || null;
    const img = pictures.find(i => [p.thumbnail, p.image].includes(i.getAttribute("src")));
    const r = img?.getBoundingClientRect();
    const seen = r && r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    return { src, rect: seen ? { x: r.left, y: r.top, w: r.width, h: r.height } : { x: middle.x - 32, y: middle.y - 32, w: 64, h: 64 } };
  });
}

/** Save the card as it is now: words, picture and From line. */
async function saveGreeting({ quiet = false } = {}) {
  const s = state.session, g = state.greeting;
  const text = document.getElementById("greeting-input").value;
  const { greeting } = await api(`/api/sessions/${s.id}/greeting`, { method: "POST", body: { text, cardKey: g.card, frame: g.frame ?? null, sticker: g.sticker ?? null, from: g.from ?? "",
    style: String(g.card ?? "").endsWith("-minimal") ? "minimal" : "warm", occasion: g.occasion, rememberStyle: document.getElementById("greeting-remember").checked } });
  if (state.session?.id !== s.id) return;
  state.greeting = withFrom({ ...greeting, agentText: g.agentText, edited: true });
  if (!quiet) toast("Card saved.");
}

function sendFeedback(target) {
  const s = state.session, signal = target.dataset.signal, itemId = target.dataset.item;
  const commit = async () => {
    try {
      const result = await api(`/api/sessions/${s.id}/feedback`, { method: "POST", body: { itemId, signal } });
      if (signal === "like") { s.feedback.push({ item_id: itemId, signal }); return; }
      if (result.updated) return loadSession(s.id, { scroll: false });
      s.running = true; renderSessionView(); listen(s.id);
    } catch (error) { toast(error.message); }
  };
  if (signal === "like") { target.setAttribute("aria-pressed", "true"); toast("Noted. I'll lean toward things like this."); return commit(); }
  if (s.running) return;
  document.querySelectorAll(`[data-action="feedback"][data-item="${itemId}"][data-signal="${signal}"]`).forEach(b => b.setAttribute("aria-pressed", "true"));
  const label = { not_fit: "Not a fit", similar: "Finding more like", owns: "Already has" }[signal];
  const name = shortName(target.closest(".sheet-inner, .alt-row, .door")?.querySelector(".product-name")?.textContent ?? "this item").slice(0, 40);
  // The drawer sits above everything, so close it first or the toast and its Undo would be hidden behind it.
  for (const dialog of document.querySelectorAll("dialog[open]")) closeDialog(dialog);
  const unpress = () => document.querySelectorAll(`[data-action="feedback"][data-item="${itemId}"][data-signal="${signal}"]`).forEach(b => b.setAttribute("aria-pressed", "false"));
  toast(`${label}: ${name}`, { onCommit: commit, onUndo: unpress });
}

document.addEventListener("click", async event => {
  const control = event.target.closest("[data-choice], [data-group], [data-interest], [data-set], [data-date]");
  if (control && handleControlClick(control)) return;
  if (event.target.matches("dialog")) { closeDialog(event.target); return; } // a click on the backdrop
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action, s = state.session;
  try {
    if (action === "signout") { await api("/api/logout", { method: "POST" }); localStorage.setItem(SIGNED_OUT, "1"); state.user = null; location.hash = "#/"; route(); }
    else if (action === "toast-undo" && toastTimer) {
      const pending = toastTimer;
      clearTimeout(pending.id); pending.cancel(); pending.undo?.();
    }
    else if (action === "close-dialog") closeDialog(target.closest("dialog"));
    else if (action === "rail") {
      const rail = document.getElementById("card-rail");
      rail.scrollBy({ left: Number(target.dataset.dir) * rail.clientWidth * 0.8, behavior: reduceMotion() ? "auto" : "smooth" });
    }
    else if (action === "card-style") await setCardStyle(target.dataset.key);
    else if (action === "open-form") openForm();
    else if (action === "details") openDetails(target.dataset.item);
    // On a phone a tab simply shows its side (there is no "Side by side" to fall back to).
    else if (action === "door") changeDoors(() => { state.door = onPhone() ? target.dataset.side : target.dataset.side === state.door && state.door !== "both" ? "both" : target.dataset.side; });
    else if (action === "quick") sendMessage({ text: target.dataset.text });
    else if (action === "adjust") await adjustSearch(target);
    else if (action === "mic") toggleMic();
    else if (action === "clear-photo") { state.attachment = null; renderSessionView({ scroll: false }); }
    else if (action === "qa-open") openQaPicture(target.dataset.src, target.dataset.title);
    else if (action === "drop-photo") { adoptSession((await api(`/api/sessions/${state.session.id}/photo`, { method: "DELETE" })).session); renderSessionView({ scroll: false }); }
    else if (action === "write-message") startGreeting();
    else if (action === "feedback") sendFeedback(target);
    else if (action === "refresh") await refreshWindow(target);
    else if (action === "back") goBack();
    else if (action === "story-replay") replayStory(Number(target.dataset.session), target.dataset.story, target.dataset.own === "1");
    // Mid-play: start again from the first question. A new route stops the play that is running.
    else if (action === "story-restart") route();
    else if (action === "story-skip") { storySkip = true; target.disabled = true; }
    else if (action === "recent-delete") deleteRecent(target.closest("li"));
    else if (action === "bundle-inside") {
      // Open a bundle's items in place, inside the window, without redrawing the page.
      const key = target.dataset.key, open = !state.openBundles.has(key);
      if (open) state.openBundles.add(key); else state.openBundles.delete(key);
      target.setAttribute("aria-expanded", String(open)); target.textContent = open ? "Hide items" : "See what's inside";
      revealInside(target.closest(".bundle-card").querySelector(".bundle-inside"), open);
    }
    // Step 26: a gift goes into the box (or, pressed again, comes out); a bundle puts all its items in. Nothing is saved yet.
    else if (action === "choose") await toggleBoxItem(target.dataset.item, target);
    else if (action === "choose-bundle") await addBundleToBox(Number(target.dataset.bundle), target);
    else if (action === "box-remove") await removeFromBox(target.dataset.item);
    else if (action === "box-save") await saveBox();
    else if (action === "box-checkout") await checkoutBox();
    else if (action === "box-change") { state.boxEditing = s?.id ?? null; refreshBoxList(); }
    else if (action === "confirm-card") {
      await api(`/api/recipients/${target.dataset.recipient}/confirm`, { method: "POST" });
      toast("Preference card saved.");
      if (s) await loadSession(s.id, { scroll: "card-draft" }); else renderRecipient(target.dataset.recipient);
    }
    // Step 31: the card page's cells and chips.
    else if (action === "card-cell") { const cell = target.dataset.cell; const other = cardUi.open !== cell; cardUi.open = other ? cell : null; cardUi.detail = null; cardUi.adding = null; cardUi.conflict = null; renderCardCells(other ? "panel" : null); }
    else if (action === "chip-open") { const opening = cardUi.detail !== target.dataset.key; cardUi.detail = opening ? target.dataset.key : null; renderCardCells(opening ? "detail" : null); }
    else if (action === "chip-add") { cardUi.adding = target.dataset.section; cardUi.conflict = null; cardUi.draft = ""; renderCardCells(); }
    else if (action === "chip-cancel") { cardUi.adding = null; cardUi.conflict = null; cardUi.draft = ""; renderCardCells(); }
    else if (action === "chip-resolve") { const c = cardUi.conflict; if (c) await addCardEntry(cardUi.adding, c.value, target.dataset.resolve); }
    else if (action === "chip-remove") { await fadeChip(target.dataset.entry); await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { status: "removed", item: true } }); cardUi.detail = null; await refreshCardCells(); }
    else if (action === "chip-keep") { await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { status: "active", item: true } }); await refreshCardCells(); }
    else if (action === "chip-pause") { await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { paused: true, reason: target.dataset.reason || "Paused for now" } }); await refreshCardCells(); }
    else if (action === "chip-resume") { await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { paused: false } }); await refreshCardCells(); }
    else if (action === "entry-remove" || action === "entry-keep") {
      await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { status: action === "entry-keep" ? "active" : "removed" } });
      if (s) await loadSession(s.id, { scroll: false }); else if (location.hash.startsWith("#/me")) renderMyData(); else renderRecipient(state.recipient.id);
    }
    else if (action === "greeting-sticker") await changeCard("sticker", () => { state.greeting.sticker = target.dataset.sticker || null; if (state.greeting.sentAt || state.greeting.sentBefore) state.greeting.changedSinceSent = true; });
    else if (action === "greeting-frame") await changeCard("frame", () => { state.greeting.frame = target.dataset.frame || null; if (state.greeting.sentAt || state.greeting.sentBefore) state.greeting.changedSinceSent = true; });
    else if (action === "greeting-card") await changeCard("face", () => { state.greeting.card = target.dataset.card; if (state.greeting.sentAt || state.greeting.sentBefore) state.greeting.changedSinceSent = true; });
    else if (action === "greeting-wording") {
      const g = state.greeting;
      await changeCard("face", () => {
        g.text = target.dataset.index === "agent" ? g.agentText : CARD_WORDING[cardArt(g.occasion)][Number(target.dataset.index)];
        g.edited = true;
        if (g.sentAt || g.sentBefore) g.changedSinceSent = true;
      });
    }
    // Copy card and Download keep the card too (quietly), so it shows on the preference card even if it is never sent.
    else if (action === "greeting-copy-picture") {
      const copied = await copyCardPicture();
      await saveGreeting({ quiet: true }).catch(() => {});
      toast(copied ? "Card copied. Paste it into a message or an email." : "This browser can't copy pictures. Use Download instead.");
    }
    else if (action === "greeting-download") { await downloadGreeting(); await saveGreeting({ quiet: true }).catch(() => {}); }
    else if (action === "gift-box") pressGiftBox();
    else if (action === "box-see-card") seeTheCard();
    else if (action === "mail-connect") await connectGmail();
    else if (action === "mail-connect-send") await connectGmail({ thenSend: true });
    else if (action === "mail-disconnect") await disconnectGmail();
    else if (action === "cal-month") await goMonth(target.dataset.step, target.getAttribute("aria-label"));
    else if (action === "season-dismiss") dismissSeasonNote(target.closest(".season-note"));
    else if (action === "cal-day") showCalendarDay(target.dataset.date);
    else if (action === "cal-open") openCalendarItem(target.dataset.key);
    else if (action === "cal-add") openAddDate();
    else if (action === "cal-remove") {
      await api(`/api/entries/${target.dataset.entry}`, { method: "PATCH", body: { status: "removed" } });
      closeDialog(target.closest("dialog"));
      await renderCalendar(state.calendar?.ym);
      reseason();
      toast("Date removed.");
    }
    else if (action === "saved-card-download") {
      const c = state.recipient?.cards.find(x => String(x.id) === target.dataset.card);
      if (c) Object.assign(document.createElement("a"), { href: (await drawSaved(c)).toDataURL("image/png"), download: `gift-card-${c.card ?? cardArt(c.occasion)}.png` }).click();
    }
    else if (action === "greeting-copy") { await navigator.clipboard.writeText(signedWords(document.getElementById("greeting-input").value, (state.greeting.from ?? "").trim())); toast("Words copied."); }
    else if (action === "delete-recipient") { if (confirm("Delete this card and its gift history? This cannot be undone.")) { await api(`/api/recipients/${target.dataset.recipient}`, { method: "DELETE" }); location.hash = "#/gifts"; } }
    else if (action === "delete-session") { if (confirm("Delete this gift chat?")) { await api(`/api/sessions/${target.dataset.session}`, { method: "DELETE" }); renderMyData(); } }
    else if (action === "delete-all") { if (confirm("Delete your account and everything saved with it? This cannot be undone.")) { await api("/api/me", { method: "DELETE" }); localStorage.removeItem(dismissKey()); localStorage.setItem(SIGNED_OUT, "1"); state.user = null; location.hash = "#/"; route(); } }
  } catch (error) { toast(error.message); }
});

document.addEventListener("change", async event => {
  const el = event.target;
  // Choosing a month or day by hand clears the quick date that was pressed.
  if (el.matches("[data-controls] .date-pick select")) { el.closest("[data-field]").querySelectorAll("[data-date]").forEach(c => c.setAttribute("aria-pressed", "false")); return; }
  if (el.id === "more-holidays") {
    // Kept in this browser only; the grid is drawn again with or without the minor holidays.
    localStorage.setItem("gc-more-holidays", el.checked ? "1" : "0");
    await renderCalendar(state.calendar?.ym, { change: true });
    document.getElementById("more-holidays")?.focus({ preventScroll: true });
    return;
  }
  if (el.id === "seasonal-switch") {
    try { takeSeason(await api("/api/me", { method: "PATCH", body: { seasonalTheme: el.checked } })); reseason(); toast(el.checked ? "Seasonal theme on." : "Seasonal theme off."); }
    catch (error) { el.checked = !el.checked; toast(error.message); }
    return;
  }
  if (el.id === "photo-input" && el.files[0]) { state.attachment = await readPhoto(el.files[0]); renderSessionView({ scroll: false }); document.getElementById("chat-input")?.focus(); }
});
document.addEventListener("input", event => {
  const el = event.target;
  if (el.id === "greeting-input") {
    updatePreviewText();
    state.greeting.text = el.value; state.greeting.edited = true;
    document.querySelectorAll('[data-action="greeting-wording"]').forEach(c => c.setAttribute("aria-pressed", "false"));
    cardChanged();
  }
  else if (el.id === "greeting-from") {
    // The From line shows on the card as it is typed; empty means none.
    state.greeting.from = el.value;
    document.getElementById("greeting-preview").classList.toggle("has-from", Boolean(el.value.trim()));
    updatePreviewText();  // a From line changes the words' zone (step 24)
    cardChanged();
  }
  else if (el.id === "greeting-to") cardChanged();
  else if (el.id === "chat-input" || el.id === "card-input") {
    // The shopper typing while the mic listens: their words win, the mic stops (the recogniser's own writes fire no input event).
    if (el.id === "chat-input") stopMic();
    autoGrow(el);
  }
  else if (el.matches("[data-controls] [data-input]")) {
    // Typing a value clears the quick choice that was pressed for it.
    el.closest("[data-field]").querySelectorAll("[data-set], [data-date]").forEach(c => c.setAttribute("aria-pressed", "false"));
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && ["chat-input", "card-input"].includes(event.target.id)) { event.preventDefault(); event.target.form.requestSubmit(); }
});
// "toggle" does not bubble, so it is caught on the way down. Remembers whether Recent gift chats was left open.
document.addEventListener("toggle", event => {
  if (event.target.id === "recent-chats") localStorage.setItem("gc-recent-open", event.target.open ? "1" : "0");
}, true);
window.addEventListener("hashchange", () => { route(); });
// The calendar's pictures may be missing: a banner falls back to a plain band, a stamp to a drawn dot.
document.addEventListener("error", event => {
  const el = event.target;
  if (el.matches?.("img.cal-banner-art")) { el.closest(".cal-banner")?.classList.add("no-art"); el.remove(); }
  else if (el.matches?.("img.stamp")) el.replaceWith(Object.assign(document.createElement("span"), { className: `stamp stamp-dot dot-${el.dataset.dot || "holiday"}` }));
  // The gift box pictures may be missing too: the small box drawn in code takes their place.
  else if (el.matches?.("img.chosen-box, img.gift-box-art")) {
    const drawn = document.createElement("span");
    drawn.className = `${el.className} drawn`;
    drawn.innerHTML = DRAWN_BOX;
    el.replaceWith(drawn);
  }
}, true);

const [me, questionnaire, fields, themes, stories] = await Promise.all([api("/api/me"), api("/api/questionnaire"), api("/api/fields"), api("/api/themes"), api("/api/stories")]);
state.stories = stories.stories;
state.user = me.user; state.agent = me.agent; state.questionnaire = questionnaire; state.fields = fields.fields; state.backgrounds = themes.backgrounds;
state.cardStyles = themes.cardStyles ?? [];
state.greetingCards = themes.greetingCards ?? [];
state.frames = themes.frames ?? [];  // the card borders (steps 28 and 29)
state.stickers = themes.stickers ?? [];  // the sticker sets (step 29)
takeSeason(me);
// The public demo (step 12): a line on privacy in the footer.
state.publicMode = Boolean(me.publicMode);
state.intakeDefaults = Boolean(me.intakeDefaults);
// Step 40: where the data outlives a restart (a backup is set up), the line no longer says it is cleared.
if (state.publicMode) document.querySelector(".site-footer")?.insertAdjacentHTML("beforeend", me.dataKept
  ? "<p class=\"footer-privacy\">This is a demo. You can delete your data at any time in My data.</p>"
  : "<p class=\"footer-privacy\">This is a demo. Its data is cleared whenever the app restarts or is updated, and you can delete yours at any time in My data.</p>");
// Step 37 (O-2): in the public demo, a visitor nobody signed in is signed in by the page with the given name (the existing
// POST /api/login: a new account of their own), unless this browser signed out before. Then on to the page asked for.
let autoLoginError = "";
autoName = state.publicMode && me.autoLoginName ? me.autoLoginName : null;  // step 39: also used to sign in again after a restart
if (!state.user && state.publicMode && me.autoLoginName && !localStorage.getItem(SIGNED_OUT)) {
  try {
    state.user = (await api("/api/login", { method: "POST", body: { identifier: me.autoLoginName } })).user;
    takeSeason(await api("/api/me"));
    renderNav();
  } catch (error) { autoLoginError = error.message; }
}
// Back from Google's consent page (step 23): say how it went, once, and take the mark off the address.
const mailResult = new URLSearchParams(location.search).get("mail");
if (mailResult) {
  history.replaceState(null, "", `${location.pathname}${location.hash}`);
  setTimeout(() => toast(mailResult === "connected" ? "Gmail connected." : "Gmail was not connected."), 600);
  resumePendingSend(mailResult === "connected");
}
route();
// The automatic sign-in was refused (the per-IP cap): the sign-in form, with the cap's message.
if (autoLoginError) renderSignIn(autoLoginError);
// The stories' cards, so a story opened straight from a link still shows its card's face.
if (state.user) api("/api/recipients").then(({ recipients }) => { if (!Object.keys(state.storyCards).length) rememberStoryCards(recipients); }).catch(() => {});
