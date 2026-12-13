// Step 43: the team's TikTok and Instagram samples beside a Trending flag. They are read from the team's rank files,
// attached to a flag whose keyword was sampled, and said as what the posts drew: never as a rise, never as a ranking.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadResearch, readSocialSamples } from "../server/research.mjs";
import { config } from "../server/config.mjs";
import { trendSentence, trendSource } from "../web/trend-text.js";

const research = loadResearch(fileURLToPath(new URL("../research", import.meta.url)), { trendSupplement: config.trendSupplementFile });

test("the team's files give four sampled keywords: TikTok for all four, Instagram for three; unsampled keywords have nothing", () => {
  const s = research.social;
  assert.deepEqual([...s.keys()].sort(), ["gaming controller", "gaming headset", "gaming keyboard", "gaming mouse"]);
  assert.deepEqual(s.get("gaming keyboard"), [
    { platform: "TikTok", posts: 3, median: 1300, likeRate: 0.54, from: "2026-11-27", to: "2026-11-30" },
    { platform: "Instagram", posts: 2, median: 13150, likeRate: 3.4, from: "2026-12-01", to: "2026-12-02" }]);
  assert.deepEqual(s.get("gaming controller").map(e => e.platform), ["TikTok"], "no Instagram sample for the controller");
  assert.equal(s.get("unicorn toys"), undefined);
  assert.equal(s.get("gold necklace"), undefined);
});

test("rows without a sample are skipped, one entry per platform, TikTok first", () => {
  const rows = [
    { search_term: "Thing", platform: "Instagram", sample_n: "2", median_views_or_plays: "500.0", median_likes_per_100_views: "1.234", window_start: "2026-12-01", window_end: "2026-12-02" },
    { search_term: "thing", platform: "TikTok", sample_n: "3", median_views_or_plays: "90", median_likes_per_100_views: "", window_start: "", window_end: "" },
    { search_term: "thing", platform: "TikTok", sample_n: "9", median_views_or_plays: "999", median_likes_per_100_views: "1", window_start: "", window_end: "" },
    { search_term: "empty", platform: "TikTok", sample_n: "", median_views_or_plays: "", median_likes_per_100_views: "" },
    { search_term: "", platform: "TikTok", sample_n: "3", median_views_or_plays: "10" }];
  const s = readSocialSamples(rows);
  assert.deepEqual([...s.keys()], ["thing"]);
  assert.deepEqual(s.get("thing"), [{ platform: "TikTok", posts: 3, median: 90, likeRate: 0, from: null, to: null }, { platform: "Instagram", posts: 2, median: 500, likeRate: 1.23, from: "2026-12-01", to: "2026-12-02" }]);
});

test("the sentence adds what the posts drew, after the flag's own sentence; the source says the samples are small", () => {
  const flag = { topic: "gaming keyboard", growthPct: 30, windowEnd: "2026-11-22", walmartRank: 3, checkedOn: "2026-12-09", social: research.social.get("gaming keyboard") };
  assert.equal(trendSentence(flag), 'US searches for "gaming keyboard" rose about 30% (to Nov 22, 2026). One of Walmart\'s best sellers for that search. Seen on TikTok (median 1,300 plays in 3 posts) and Instagram (median 13,150 views in 2 posts).');
  assert.equal(trendSource(flag), "Source: Google Trends, compiled by the team; Walmart best-seller order, checked Dec 9, 2026. Social samples: public posts, Nov 27, 2026 to Dec 2, 2026, compiled by the team; small samples, not a measure of growth.");
  const one = { topic: "gaming controller", growthPct: 42, windowEnd: "2026-11-22", social: research.social.get("gaming controller") };
  assert.match(trendSentence(one), /rose about 42% \(to Nov 22, 2026\)\. Seen on TikTok \(median 6,400 plays in 3 posts\)\.$/);
  // The social words never claim a rise.
  assert.doesNotMatch(trendSentence(flag).split("Seen on")[1], /rose|rising|trend|grow/i);
  // A flag without samples reads as before.
  const bare = { topic: "unicorn toys", growthPct: 62, windowEnd: "2026-11-22" };
  assert.equal(trendSentence(bare), 'US searches for "unicorn toys" rose about 62% (to Nov 22, 2026).');
  assert.equal(trendSource(bare), "Source: Google Trends, compiled by the team.");
});
