// The Trending flag's words (steps 17, 33, 35): the sentence under the flag and the source line in the details. Shared by
// the page and the tests, so the wording is checked where it is written. Plain module, no build step.

/** "Nov 22, 2026" from "2026-11-22" (the page's own short date). */
const shortDate = value => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  const date = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

/** Step 39: a flag that rests on Walmart's best-seller order alone: no Google keyword, no percentage. */
const fromWalmart = t => t?.own === "walmart";
/** Step 35: a keyword that held steady but is measured in a rising category of the team's data. */
const fromCategory = t => Boolean(t?.category && t.own === "stable");

/**
 * What the flag says. A keyword rising itself: `US searches for "gaming keyboard" rose about 30% (to Nov 22, 2026).`
 * A category keyword (step 35): `3 of 4 related Google searches for gaming accessories rose (to Nov 22, 2026); "gaming
 * mouse" itself held steady.` A pin from a best-seller search adds `One of Walmart's best sellers for that search.`
 */
/** Step 43: the team's TikTok and Instagram samples for the keyword, when it has any: what the posts drew, never a rise. */
const count = n => Number(n).toLocaleString("en-US");
const socialList = t => (t?.social ?? []).map(s => `${s.platform} (median ${count(s.median)} ${s.platform === "TikTok" ? "plays" : "views"} in ${s.posts} posts)`);
const socialClause = t => (socialList(t).length ? ` Seen on ${socialList(t).join(" and ")}.` : "");
const socialSource = t => {
  const s = t?.social ?? [];
  if (!s.length) return "";
  const from = s.map(x => x.from).filter(Boolean).sort()[0], to = s.map(x => x.to).filter(Boolean).sort().at(-1);
  return ` Social samples: public posts${from && to ? `, ${shortDate(from)} to ${shortDate(to)}` : ""}, compiled by the team; small samples, not a measure of growth.`;
};
export const trendSentence = t => `${baseSentence(t)}${socialClause(t)}`;
const baseSentence = t => fromWalmart(t)
  ? `One of Walmart's best sellers for "${t.topic}"${t.checkedOn ? ` (checked ${shortDate(t.checkedOn)})` : ""}.`
  : `${fromCategory(t)
  ? `${t.category.rising} of ${t.category.measured} related Google searches for ${String(t.category.scope ?? "").toLowerCase()} rose${t.windowEnd ? ` (to ${shortDate(t.windowEnd)})` : ""}; "${t.topic}" itself held steady.`
  : `US searches for "${t.topic}" rose${t.growthPct > 0 ? ` about ${t.growthPct}%` : ""}${t.windowEnd ? ` (to ${shortDate(t.windowEnd)})` : ""}.`}${t.walmartRank ? " One of Walmart's best sellers for that search." : ""}`;

/** Where the flag comes from: the team's Google Trends data (a category signal names its count), and Walmart's order when pinned. */
export const trendSource = t => `${baseSource(t)}${socialSource(t)}`;
const baseSource = t => fromWalmart(t) ? `Source: Walmart best-seller order${t.checkedOn ? `, checked ${shortDate(t.checkedOn)}` : ""}.` : `Source: Google Trends, compiled by the team${fromCategory(t) ? ` (category signal: ${t.category.measured} searches)` : ""}${t.walmartRank ? `; Walmart best-seller order, checked ${shortDate(t.checkedOn)}` : ""}.`;
