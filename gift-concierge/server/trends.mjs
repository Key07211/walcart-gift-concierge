// Trend signals.
//  - Discovery: a trend table compiled ahead of time (data/trends.json). The agent reads it; it is not live.
//  - Validation: Wikimedia pageviews for a topic, last 7 days against the 28 days before.
import fs from "node:fs";

const DAY = 24 * 3600 * 1000;
// Wikimedia asks automated clients to identify themselves. Generic on purpose: no personal contact details.
const USER_AGENT = "gift-concierge-prototype/0.1 (student hackathon project)";

export function loadTrendTable(file) {
  try {
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

/** Entries matching any of the interests or the occasion. Each keeps its source and collection date. */
export function trendingGifts(table, { interests = [], occasion } = {}) {
  const wanted = interests.map(i => String(i).toLowerCase().split("/")[0]);
  const occ = occasion ? String(occasion).toLowerCase() : null;
  const matches = table.filter(row => {
    const rowInterests = (row.interests || []).map(i => String(i).toLowerCase());
    const rowOccasions = (row.occasions || []).map(o => String(o).toLowerCase());
    return wanted.some(w => rowInterests.some(r => r.includes(w) || w.includes(r))) || (occ && rowOccasions.includes(occ));
  });
  return matches.slice(0, 8).map(row => ({
    topic: row.topic, why: row.why, direction: row.direction, interests: row.interests, occasions: row.occasions?.length ? row.occasions : undefined,
    source: row.source, collected_on: row.collected_on, region: row.region || "US",
    walmart: row.walmart || null
  }));
}

function average(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0; }

export function createMomentum({ db, fetchImpl = fetch, now = Date.now }) {
  async function cachedJson(url) {
    const hit = db.prepare("SELECT body, fetched_at FROM api_cache WHERE key = ?").get(url);
    if (hit && now() - hit.fetched_at < DAY) return JSON.parse(hit.body);
    const response = await fetchImpl(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(6000) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Wikimedia HTTP ${response.status}`);
    const data = await response.json();
    db.prepare("INSERT INTO api_cache (key, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at")
      .run(url, JSON.stringify(data), now());
    return data;
  }

  const stamp = time => new Date(time).toISOString().slice(0, 10).replaceAll("-", "");

  /** Is interest in this topic rising? Returns null fields when Wikipedia has no matching article. */
  async function check(topic) {
    const name = String(topic ?? "").trim().slice(0, 80);
    if (!name) return { topic: name, found: false };
    const search = await cachedJson(`https://en.wikipedia.org/w/api.php?action=opensearch&limit=1&namespace=0&format=json&search=${encodeURIComponent(name)}`);
    const title = search?.[1]?.[0];
    if (!title) return { topic: name, found: false };
    const end = now() - 2 * DAY, start = end - 34 * DAY; // pageview data lags by a day or two
    const article = encodeURIComponent(title.replaceAll(" ", "_"));
    const data = await cachedJson(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${article}/daily/${stamp(start)}/${stamp(end)}`);
    const views = (data?.items || []).map(item => item.views);
    if (views.length < 14) return { topic: name, found: false };
    const recent = average(views.slice(-7)), before = average(views.slice(0, -7));
    const change = before > 0 ? Math.round(((recent - before) / before) * 100) : null;
    return {
      topic: name, found: true, article: title,
      direction: change == null ? "unknown" : change >= 15 ? "rising" : change <= -15 ? "falling" : "steady",
      change_percent: change, daily_views_last_7_days: Math.round(recent),
      window: `${new Date(start).toISOString().slice(0, 10)} to ${new Date(end).toISOString().slice(0, 10)}`,
      source: "Wikimedia pageviews, en.wikipedia"
    };
  }

  return { check };
}
