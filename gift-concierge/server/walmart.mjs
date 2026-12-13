// Walmart I/O Affiliate API data layer: signed requests, one product shape, cache, daily call count.
// The signing scheme follows the team's worker/walmart.mjs (SHA256withRSA over id, timestamp, key version).
import crypto from "node:crypto";
import fs from "node:fs";

const BASE = "https://developer.api.walmart.com/api-proxy/service/affil/product/v2";
const HOUR = 3600_000;
const TTL = { search: HOUR, related: HOUR, lookup: 6 * HOUR, reviews: 6 * HOUR, taxonomy: 7 * 24 * HOUR, stores: 7 * 24 * HOUR };
const SORTS = new Set(["relevance", "bestseller", "customerRating", "price", "new"]);

export class WalmartError extends Error {
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}

export function signedHeaders({ consumerId, keyVersion, privateKey }, now = Date.now()) {
  const timestamp = String(now);
  const signature = crypto.createSign("RSA-SHA256")
    .update(`${consumerId}\n${timestamp}\n${keyVersion}\n`).sign(privateKey, "base64");
  return {
    accept: "application/json",
    "WM_CONSUMER.ID": consumerId,
    "WM_CONSUMER.INTIMESTAMP": timestamp,
    "WM_SEC.KEY_VERSION": keyVersion,
    "WM_SEC.AUTH_SIGNATURE": signature
  };
}

const text = (value, limit) => String(value ?? "")
  .replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);

const number = value => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function imageUrl(value) {
  try {
    const url = new URL(value);
    const ok = url.protocol === "https:" &&
      ["walmartimages.com", "walmartimages.net"].some(h => url.hostname === h || url.hostname.endsWith("." + h));
    return ok ? url.href : null;
  } catch { return null; }
}

/** Turn any Affiliate API item into the one product shape the rest of the app uses. Null when unusable. */
export function normalizeProduct(item) {
  if (!item || !/^\d+$/.test(String(item.itemId)) || typeof item.name !== "string" || !item.name.trim()) return null;
  const price = number(item.salePrice);
  if (price == null || price === 0) return null;
  if (item.availableOnline === false) return null;
  const stock = String(item.stock ?? "").toLowerCase();
  if (stock && stock !== "available") return null;
  const id = String(item.itemId);
  const msrp = number(item.msrp);
  const rating = number(item.customerRating);
  const categoryPath = text(item.categoryPath, 300).replace(/^Home Page\//, "");
  const flags = [];
  if (item.clearance === true) flags.push("clearance");
  if (item.rollBack === true) flags.push("rollback");
  if (item.flashDeal === true || item.isDailyDeal === true || item.limitedTimeDeal === true) flags.push("deal");
  return {
    id,
    name: text(item.name, 200),
    brand: text(item.brandName, 80) || null,
    price,
    wasPrice: msrp != null && msrp > price ? msrp : null,
    rating: rating > 0 && rating <= 5 ? rating : null,
    reviews: number(item.numReviews),
    image: imageUrl(item.largeImage) || imageUrl(item.mediumImage) || imageUrl(item.thumbnailImage),
    thumbnail: imageUrl(item.mediumImage) || imageUrl(item.thumbnailImage),
    categoryPath,
    category: categoryPath.split("/").filter(Boolean).pop() || null,
    categoryId: typeof item.categoryNode === "string" ? item.categoryNode : null,
    url: `https://www.walmart.com/ip/${id}`,
    addToCartUrl: `https://affil.walmart.com/cart/addToCart?items=${id}`,
    seller: text(item.sellerInfo, 80) || null,
    soldByWalmart: item.marketplace === false,
    // Delivery signals. The API gives no arrival date, so these are what we can go on.
    inStores: item.offerType === "ONLINE_AND_STORE",
    twoDay: item.isTwoDayShippingEligible === true,
    preOrder: item.preOrder === true,
    shipRate: number(item.standardShipRate),
    flags,
    description: text(item.shortDescription || item.longDescription, 600) || null
  };
}

export function createWalmart({ db, consumerId, keyVersion, privateKeyFile, privateKey, fetchImpl = fetch, now = Date.now, log = console, dailyLimit = null }) {
  const configured = Boolean(consumerId && keyVersion && (privateKey || privateKeyFile));
  let key = privateKey || null;

  function credentials() {
    if (!configured) throw new WalmartError("WALMART_NOT_CONFIGURED");
    if (!key) {
      try { key = fs.readFileSync(privateKeyFile, "utf8"); }
      catch { throw new WalmartError("WALMART_INVALID_KEY", "private key file could not be read"); }
    }
    return { consumerId, keyVersion, privateKey: key };
  }

  function callsTodayCount() {
    const day = new Date(now()).toISOString().slice(0, 10);
    return db.prepare("SELECT count FROM api_calls WHERE day = ?").get(day)?.count ?? 0;
  }
  function countCall() {
    const day = new Date(now()).toISOString().slice(0, 10);
    db.prepare("INSERT INTO api_calls (day, count) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1").run(day);
    const { count } = db.prepare("SELECT count FROM api_calls WHERE day = ?").get(day);
    if (count === 4000) log.warn("Walmart API: 4000 calls today; the daily limit is 5000.");
    return count;
  }

  async function request(url) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetchImpl(url, { headers: signedHeaders(credentials(), now()), signal: AbortSignal.timeout(5000) });
        if (response.status === 401 || response.status === 403) {
          throw new WalmartError("WALMART_ACCESS_REJECTED", "check the consumer ID, key version and private key");
        }
        if (!response.ok) throw new WalmartError("WALMART_UNAVAILABLE", `HTTP ${response.status}`);
        return await response.json();
      } catch (error) {
        lastError = error instanceof WalmartError ? error : new WalmartError("WALMART_UNAVAILABLE", error.message);
        if (lastError.code !== "WALMART_UNAVAILABLE") break;
      }
    }
    throw lastError;
  }

  /** GET with cache. Returns { data, cached }. */
  async function get(kind, pathname, params = {}) {
    const url = new URL(`${BASE}/${pathname}`);
    for (const [name, value] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      if (value != null && value !== "") url.searchParams.set(name, String(value));
    }
    const cacheKey = url.pathname.replace(/^.*\/v2\//, "") + url.search;
    const hit = db.prepare("SELECT body, fetched_at FROM api_cache WHERE key = ?").get(cacheKey);
    if (hit && now() - hit.fetched_at < TTL[kind]) return { data: JSON.parse(hit.body), cached: true };
    credentials(); // fail before counting a call that cannot be made
    // The public demo's daily cap (step 12): past it, nothing new is asked of Walmart until tomorrow (cached answers still serve).
    if (dailyLimit && callsTodayCount() >= dailyLimit) throw new WalmartError("WALMART_DAILY_LIMIT", "today's Walmart allowance for this demo is used up; please try again tomorrow");
    countCall();
    const data = await request(url);
    db.prepare("INSERT INTO api_cache (key, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at")
      .run(cacheKey, JSON.stringify(data), now());
    return { data, cached: false };
  }

  const products = list => (Array.isArray(list) ? list : []).map(normalizeProduct).filter(Boolean);

  return {
    configured,
    /** The API's own answer, uncut, with the same cache and call count. Used by the snapshot builder. */
    raw: get,

    /** `start` is the 1-based position of the first result, for the next page of a search. */
    async search({ query, maxPrice, minPrice, sort = "relevance", categoryId, limit = 8, start }) {
      const params = { query: text(query, 120), numItems: Math.min(25, Math.max(1, Math.round(limit))), responseGroup: "full" };
      if (number(start) > 1) params.start = Math.round(start);
      if (!params.query) throw new WalmartError("INVALID_SEARCH", "query is empty");
      if (SORTS.has(sort) && sort !== "relevance") {
        params.sort = sort;
        if (sort === "price") params.order = "ascending";
      }
      if (categoryId && /^[\d_]+$/.test(categoryId)) params.categoryId = categoryId;
      const low = number(minPrice) ?? 0, high = number(maxPrice);
      if (high != null) { params.facet = "on"; params["facet.range"] = `price:[${low} TO ${high}]`; }
      const { data, cached } = await get("search", "search", params);
      // The price facet is a hint to Walmart; enforce the range here as well.
      const items = products(data.items).filter(p => (high == null || p.price <= high) && p.price >= low);
      return { products: items, total: number(data.totalResults) ?? items.length, cached };
    },

    async lookup(ids) {
      const wanted = [...new Set(ids.map(String).filter(id => /^\d+$/.test(id)))].slice(0, 20);
      if (!wanted.length) return { products: [], cached: true };
      const { data, cached } = await get("lookup", "items", { ids: wanted.join(",") });
      return { products: products(data.items), cached };
    },

    async related(itemId) {
      if (!/^\d+$/.test(String(itemId))) throw new WalmartError("INVALID_ITEM");
      const { data, cached } = await get("related", "nbp", { itemId });
      return { products: products(data), cached };
    },

    async reviews(itemId) {
      if (!/^\d+$/.test(String(itemId))) throw new WalmartError("INVALID_ITEM");
      const { data, cached } = await get("reviews", `reviews/${itemId}`);
      const stats = data.reviewStatistics || {};
      return {
        cached,
        average: number(stats.averageOverallRating),
        total: number(stats.totalReviewCount),
        distribution: Object.fromEntries((stats.ratingDistributions || []).map(d => [d.ratingValue, number(d.count)])),
        reviews: (data.reviews || []).slice(0, 6).map(r => ({
          rating: number(r.overallRating?.rating), title: text(r.title, 100), text: text(r.reviewText, 320)
        }))
      };
    },

    /** Walmart stores near a ZIP code, nearest first. The ZIP stays on this server. */
    async stores(zip) {
      if (!/^\d{5}$/.test(String(zip))) throw new WalmartError("INVALID_ZIP");
      const { data, cached } = await get("stores", "stores", { zip });
      const stores = (Array.isArray(data) ? data : []).slice(0, 5).map(s => ({
        name: text(s.name, 80), address: text(s.streetAddress, 120), city: text(s.city, 60), state: text(s.stateProvCode, 4), zip: text(s.zip, 10)
      })).filter(s => s.name);
      return { stores, cached };
    },

    callsToday() {
      const day = new Date(now()).toISOString().slice(0, 10);
      return db.prepare("SELECT count FROM api_calls WHERE day = ?").get(day)?.count ?? 0;
    }
  };
}
