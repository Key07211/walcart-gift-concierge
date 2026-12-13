// Page transitions (step 11). The gift wrap that opens onto the concierge (T1, "unwrap") and closes over a finished
// story (T3, "wrap up"), and the content entrance both use. Only transform, opacity and clip-path move, on one fixed
// layer (#cover) that is hidden from screen readers; the ending's dialog (#wrap-end) sits above it.
// Timings are in ms from the trigger and follow design-docs/step11-transitions.md.

import { pageBlockDelay } from "./transitions.js";

export const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The shared easings, read from the CSS variables so the stylesheet and the scripts use one set. */
export const ease = name => getComputedStyle(document.documentElement).getPropertyValue(`--ease-${name}`).trim() || "ease";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = (t0, ms) => pause(Math.max(0, t0 + ms - performance.now()));

let busy = false;
/** True while a cover transition is moving, so the page can ignore a second click. */
export const coverBusy = () => busy;

function parts() {
  const c = document.getElementById("cover"), q = s => c.querySelector(s);
  return { c, left: q(".cover-door.left"), right: q(".cover-door.right"), v: q(".cover-ribbon.v"), h: q(".cover-ribbon.h"),
    badge: q(".cover-badge"), spark: q(".cover-badge svg"), label: q(".cover-label") };
}
const all = p => [p.left, p.right, p.v, p.h, p.badge, p.spark, p.label];
const play = (el, frames, delay, duration, easing) => el.animate(frames, { delay, duration, easing, fill: "both" });
const reset = p => { for (const el of all(p)) for (const a of el.getAnimations()) a.cancel(); };

/** Doors slide in and meet, the ribbon is drawn down then across, the badge pops with the spark turning into place. */
function close(p, at, instant = false) {
  const t = ms => (instant ? 0 : ms), e = ease("enter");
  play(p.left, [{ transform: "translateX(-100%)" }, { transform: "none" }], t(at), t(380), e);
  play(p.right, [{ transform: "translateX(100%)" }, { transform: "none" }], t(at), t(380), e);
  play(p.v, [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], t(at + 300), t(260), e);
  play(p.h, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], t(at + 380), t(260), e);
  play(p.badge, [{ transform: "scale(0)" }, { transform: "scale(1)" }], t(at + 500), t(320), ease("pop"));
  play(p.spark, [{ transform: "rotate(-60deg)" }, { transform: "rotate(0deg)" }], t(at + 500), t(320), ease("pop"));
}
/** The ribbon goes back the way it came, the badge shrinks away, the doors part. Resolves when they are open. */
function open(p, extra = []) {
  const x = ease("exit");
  play(p.v, [{ transform: "scaleY(1)" }, { transform: "scaleY(0)" }], 0, 180, x);
  play(p.h, [{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], 0, 180, x);
  for (const el of [p.badge, p.label, ...extra]) play(el, [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.9)" }], 0, 180, x);
  play(p.left, [{ transform: "none" }, { transform: "translateX(-100%)" }], 120, 480, ease("door"));
  return play(p.right, [{ transform: "none" }, { transform: "translateX(100%)" }], 120, 480, ease("door")).finished.catch(() => {});
}
function hide(p) { p.c.hidden = true; reset(p); }

/**
 * Elements enter one after another: each rises 14 px and fades in over 420 ms, 60 ms apart (or at the given times).
 * Returns when the last one has arrived.
 */
export function staggerIn(elements, { start = 0, gap = 60, times = null } = {}) {
  if (reduceMotion()) return Promise.resolve();
  const runs = elements.filter(Boolean).map((el, i) => el.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
    { delay: times?.[i] ?? start + i * gap, duration: 420, easing: ease("enter"), fill: "backwards" }));
  return Promise.all(runs.map(a => a.finished.catch(() => {}))).then(() => {});
}

/**
 * Step 30, a page's blocks after the "page" fade: each rises 8 px and fades in over 240 ms, 40 ms apart; the seventh
 * and later ones come with the sixth, so the page is complete 440 ms after it starts. Resolves when all have arrived.
 */
export function pageIn(elements) {
  if (reduceMotion()) return Promise.resolve();
  const runs = elements.filter(Boolean).map((el, i) => el.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
    { delay: pageBlockDelay(i), duration: 240, easing: ease("enter"), fill: "backwards" }));
  return Promise.all(runs.map(a => a.finished.catch(() => {}))).then(() => {});
}

/**
 * T1, the unwrap: the cover closes over the Walmart home, the route changes underneath (navigate renders the new page,
 * kept hidden), then the cover opens and enter() brings the content in. The cover always comes off, even when navigate
 * fails or hangs.
 */
export async function unwrap({ pressed = null, navigate, enter }) {
  if (busy) return;
  busy = true;
  const p = parts(), t0 = performance.now();
  try {
    reset(p);
    p.label.textContent = "Gift Concierge";
    p.c.dataset.mode = "unwrap";
    p.c.hidden = false;
    pressed?.animate([{ transform: "scale(1)" }, { transform: "scale(0.97)" }], { duration: 100, easing: ease("exit"), fill: "forwards" });
    close(p, 0);
    play(p.label, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], 600, 200, ease("enter"));
    await until(t0, 700);
    await Promise.race([Promise.resolve().then(navigate).catch(() => {}), pause(4000)]);
    await until(t0, 960);
    const opened = open(p);
    enter?.(280);  // content from 1240 ms
    await opened;
  } finally {
    hide(p);
    busy = false;
  }
}

/**
 * T3, the wrap-up at the end of a story: after a beat the cover closes over the finished chat and the ending appears
 * with three buttons. It stays until one is pressed (Esc is "See the chat"). instant shows the end state at once.
 * face, if given, is a small card face (a link carrying data-wrap="card") shown above the title; it pops in with the title.
 * buttons: which buttons, in order (a story: Replay story, See the chat, Back to gifts; an ordinary chat, step 19: Back
 * to gifts first, then See the chat). The first is the main one and has the focus.
 * actions: { replay, chat, back, card } are called when the cover has done its part.
 */
export function wrapUp({ title, line, note, face = "", instant = false, buttons: which = ["replay", "chat", "back"], actions }) {
  const p = parts(), end = document.getElementById("wrap-end");
  if (busy && !instant) return;
  busy = !instant;
  reset(p);
  p.label.textContent = "";
  p.c.dataset.mode = "wrap";
  p.c.hidden = false;
  close(p, 500, instant);
  end.innerHTML = `<div class="wrap-end-inner">
      ${face ? `<div class="wrap-end-face">${face}</div>` : ""}
      <h2 id="wrap-end-title" class="wrap-end-title">${title}</h2>
      <p class="wrap-end-line">${line}</p>
      <div class="wrap-end-actions">${which.map((w, i) => {
        const label = { replay: "Replay story", chat: "See the chat", back: "Back to gifts" }[w];
        const look = i === 0 ? "btn yellow" : w === "chat" ? "btn wrap-outline" : "btn wrap-text";
        return `<button type="button" class="${look}" data-wrap="${w}">${label}</button>`;
      }).join("")}</div>
      <p class="wrap-end-note">${note}</p></div>`;
  end.hidden = false;
  // In Tab order: the card face, then the buttons. Focus starts on the first button (Replay story in a story).
  const buttons = [...end.querySelectorAll("[data-wrap]")], first = end.querySelector(".wrap-end-actions button");
  const fade = (el, at, ms = 200) => instant || !el ? null : el.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
    { delay: at, duration: ms, easing: ease("enter"), fill: "backwards" });
  // The tag behind the words shows only once the doors have met (it is door blue, over the ribbon).
  if (!instant) end.querySelector(".wrap-end-inner").animate([{ opacity: 0 }, { opacity: 1 }], { delay: 880, duration: 1, fill: "backwards" });
  const card = end.querySelector(".wrap-end-face");
  if (card && !instant) card.animate([{ opacity: 0, transform: "scale(0.85)" }, { opacity: 1, transform: "none" }], { delay: 1200, duration: 420, easing: ease("pop"), fill: "backwards" });
  fade(end.querySelector(".wrap-end-title"), 1200);
  fade(end.querySelector(".wrap-end-line"), 1300);
  end.querySelectorAll(".wrap-end-actions button").forEach((b, i) => fade(b, 1500 + i * 60, 420));
  fade(end.querySelector(".wrap-end-note"), 1700, 300);
  const settle = () => { busy = false; if (end.contains(document.activeElement) === false) first.focus({ preventScroll: true }); };
  if (instant) settle(); else setTimeout(settle, 1560);

  let done = false;
  const finish = async which => {
    if (done || busy) return;  // still closing: a press now is ignored
    done = true;
    end.removeEventListener("keydown", keys); document.removeEventListener("keydown", escape, true);
    // Replay: the doors stay shut and the replay's own page change takes the cover away (dropCover) under its circle.
    if (which === "replay") { end.hidden = true; actions.replay(); return; }
    busy = true;
    try {
      const away = [end.querySelector(".wrap-end-inner")];
      // Back to gifts and the card face both change the page under the closed wrap, then open onto it.
      const leaving = which === "back" || which === "card";
      if (leaving) { end.hidden = true; await Promise.race([Promise.resolve().then(actions[which]).catch(() => {}), pause(4000)]); }
      const opened = reduceMotion() ? Promise.resolve() : open(p, which === "chat" ? away : []);
      if (leaving) actions.enter?.(160);
      await opened;
    } finally {
      end.hidden = true; end.innerHTML = "";
      hide(p);
      busy = false;
    }
    if (which === "chat") actions.chat?.();
  };
  // A dialog: Tab goes round the three buttons, Esc is "See the chat".
  const keys = event => {
    if (event.key !== "Tab") return;
    const i = buttons.indexOf(document.activeElement), next = event.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length;
    event.preventDefault(); buttons[next].focus();
  };
  const escape = event => { if (event.key === "Escape" && !end.hidden) { event.preventDefault(); finish("chat"); } };
  end.addEventListener("keydown", keys);
  document.addEventListener("keydown", escape, true);
  end.onclick = event => {
    const b = event.target.closest("[data-wrap]");
    if (!b) return;
    event.preventDefault();  // the card face is a link: the page changes under the wrap, not at once
    if (b.dataset.wrap !== "card" || actions.card) finish(b.dataset.wrap);
  };
}

/** Take the cover away at once (a replay's page change does it underneath its own transition). */
export function dropCover() {
  const p = parts(), end = document.getElementById("wrap-end");
  end.hidden = true; end.innerHTML = "";
  hide(p);
  busy = false;
}

/**
 * T4, the corner gift box (step 18, in place of step 15's centre-stage packing): the chosen gift's pictures fly from the
 * card into the gift box at the bottom right of the chat, which closes over them. Nothing covers the page. Times are in
 * ms from the start (the /choose reply):
 *   0 a closed box opens again (200, pop) · 120 + 140 i picture i flies (520, door) and the box dips as it lands (140, pop)
 *   last landing + 100 = L: the box closes (320, pop) · L + 120 the count and "Packed for …" come in (200) · + 1800 the
 *   words go (200).
 * box: the #gift-box element. open() / close() swap its picture (the caller draws the states). items: [{ src, rect }] (at
 * most 5). closed(): called as the box closes (the page brings in the card then). Returns { done (resolves at
 * L + 320, when the box has closed), finish() (to the end at once), stop() (clear everything, the page is leaving) }.
 */
export function packIntoBox({ box, items, open, close, closed, caption }) {
  const anims = [], timers = [], flying = [];
  let over = false, shut = false, words = null;
  const play = (el, frames, delay, duration, name, fill = "none") => {
    const a = el.animate(frames, { delay, duration, easing: ease(name), fill });
    anims.push(a);
    return a;
  };
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  const r = box.getBoundingClientRect(), target = { x: r.left + r.width / 2, y: r.top + r.height * 0.45 };
  const n = items.length, L = 120 + 140 * Math.max(n - 1, 0) + 520 + 100;
  let resolveDone;
  const done = new Promise(res => { resolveDone = res; });
  if (box.dataset.state === "closed") { open(); play(box, [{ transform: "scale(0.92)" }, { transform: "scale(1.05)" }, { transform: "scale(1)" }], 0, 200, "pop"); }
  items.forEach((item, i) => {
    const el = document.createElement(item.src ? "img" : "span");
    el.className = "fly-item";
    if (item.src) { el.src = item.src; el.alt = ""; el.referrerPolicy = "no-referrer"; }
    Object.assign(el.style, { left: `${item.rect.x}px`, top: `${item.rect.y}px`, width: `${item.rect.w}px`, height: `${item.rect.h}px` });
    document.body.append(el);
    flying.push(el);
    const dx = target.x - (item.rect.x + item.rect.w / 2), dy = target.y - (item.rect.y + item.rect.h / 2);
    const end = 28 / Math.max(item.rect.w, item.rect.h, 28), lift = 60 + Math.hypot(dx, dy) * 0.1, at = 120 + 140 * i;
    // Along an arc, shrinking to the size of the box's opening, gone as it drops in.
    play(el, [
      { transform: "translate(0, 0) scale(1)", opacity: 1 },
      { offset: 0.5, transform: `translate(${dx * 0.5}px, ${dy * 0.5 - lift}px) scale(${(1 + end) / 2})`, opacity: 1 },
      { offset: 0.85, transform: `translate(${dx * 0.95}px, ${dy * 0.95}px) scale(${end * 1.2})`, opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(${end})`, opacity: 0 }
    ], at, 520, "door", "both");
    later(at + 520, () => { el.remove(); play(box, [{ transform: "scale(1)" }, { transform: "scale(0.94)" }, { transform: "scale(1)" }], 0, 140, "pop"); });
  });
  const shutNow = () => {
    if (shut) return;
    shut = true;
    close();
    closed?.();
  };
  later(L, () => {
    shutNow();
    play(box, [{ transform: "scale(0.9)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }], 0, 320, "pop");
  });
  later(L + 120, () => {
    const badge = box.querySelector(".gift-box-count");
    words = caption();
    if (badge) play(badge, [{ opacity: 0, transform: "scale(0.4)" }, { opacity: 1, transform: "none" }], 0, 200, "enter", "backwards");
    if (words) {
      words.hidden = false;
      play(words, [{ opacity: 0, transform: "translateX(8px)" }, { opacity: 1, transform: "none" }], 0, 200, "enter", "backwards");
      later(200 + 1800, () => play(words, [{ opacity: 1 }, { opacity: 0 }], 0, 200, "exit", "forwards").finished.then(() => { words.hidden = true; }, () => {}));
    }
  });
  later(L + 320, () => resolveDone({}));
  const clear = () => { for (const t of timers) clearTimeout(t); for (const a of anims) a.cancel(); for (const el of flying) el.remove(); if (words) words.hidden = true; };
  return {
    done,
    timeline: { L },
    /** Straight to the end: the box closed with its count, nothing in the air. */
    finish() { if (over) return; over = true; clear(); shutNow(); resolveDone({ finished: true }); },
    stop() { if (over) return; over = true; clear(); resolveDone({ stopped: true }); }
  };
}
