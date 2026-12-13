// Step 30: pure helpers for the transitions, with nothing that touches the page when imported (the tests call them
// without a browser).

/** The part of a hash before any "?": the calendar changing month is the same page. */
export const pageOf = hash => String(hash ?? "").split("?")[0];

/**
 * Which transition a change of page gets. from / to are the page kinds (landing, signin, home, chat, card, me; whether
 * the shopper is signed in is already folded into the kind), fromHash / toHash the hashes. coverRouting: the cover is
 * closed and the page changes under it. reduced: the shopper asked for reduced motion.
 *   short    from the Walmart home, or signing in: a 280 ms fade and the page's blocks staggered in
 *   fade240  back to the Walmart home
 *   wash     into a chat or a card page from the gift home, a chat or a card page: the circle (view transition)
 *   back     from a chat or a card page to the gift home: the circle closing onto its card
 *   cover    under the cover (the unwrap, a story's ending)
 *   page     any other change of page (step 30): the old page fades out (120 ms), the new one's blocks come in
 *   fade150  any of the moving ones, with reduced motion
 *   none     the first page, the page already on screen, the calendar changing month
 */
export function pageMode({ from, to, fromHash = "", toHash = "", coverRouting = false, reduced = false }) {
  let mode = "none";
  if (coverRouting) mode = "cover";
  else if (from === null || from === undefined || (from === to && to !== "chat")) mode = "none";
  else if (from === "landing") mode = "short";
  else if (to === "landing") mode = "fade240";
  else if (from === "signin" && to === "home") mode = "short";
  else if ((from === "home" || from === "chat" || from === "card") && (to === "chat" || to === "card")) mode = "wash";
  else if ((from === "chat" || from === "card") && to === "home") mode = "back";
  // Step 30: what had no transition gets the page fade, unless it is the first page or the same page.
  if (mode === "none" && !coverRouting && from != null && pageOf(fromHash) !== pageOf(toHash)) mode = "page";
  if (mode !== "none" && mode !== "cover" && reduced) mode = "fade150";
  return mode;
}

/** When the n-th block of a page starts coming in (ms): 40 ms apart, the seventh and later ones with the sixth. */
export const pageBlockDelay = i => Math.min(i, 5) * 40;

/**
 * The pictures already shown in this visit: a picture fades in the first time it loads, and not again when the page
 * is redrawn. first(src) is true once per address.
 */
export function pictureMemory(limit = 2000) {
  const seen = new Set();
  return {
    first(src) {
      const key = String(src ?? "");
      if (!key || seen.has(key)) return false;
      if (seen.size >= limit) seen.delete(seen.values().next().value);
      seen.add(key);
      return true;
    },
    has: src => seen.has(String(src ?? ""))
  };
}
