import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { createWalmart, normalizeProduct, signedHeaders } from "../server/walmart.mjs";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });

const item = (over = {}) => ({
  itemId: 123, name: "Test  Controller &amp; Case", salePrice: 20, msrp: 30, customerRating: "4.5", numReviews: 10,
  stock: "Available", availableOnline: true, marketplace: false, categoryPath: "Home Page/Video Games/Controllers",
  categoryNode: "2636_1", mediumImage: "https://i5.walmartimages.com/a.jpg", shortDescription: "<b>Good</b> pad", ...over
});

function setup(responses) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers });
    const next = responses.shift();
    return { status: next.status ?? 200, ok: (next.status ?? 200) < 400, json: async () => next.body };
  };
  const db = openDb(":memory:");
  let clock = Date.UTC(2026, 11, 6, 12);
  const walmart = createWalmart({ db, consumerId: "consumer-1", keyVersion: "1", privateKey: pem, fetchImpl, now: () => clock, log: { warn() {} } });
  return { walmart, calls, db, advance: ms => { clock += ms; } };
}

test("signature covers consumer id, timestamp and key version", () => {
  const headers = signedHeaders({ consumerId: "abc", keyVersion: "2", privateKey: pem }, 1700000000000);
  const ok = crypto.createVerify("RSA-SHA256").update("abc\n1700000000000\n2\n").verify(publicKey, headers["WM_SEC.AUTH_SIGNATURE"], "base64");
  assert.equal(ok, true);
  assert.equal(headers["WM_CONSUMER.INTIMESTAMP"], "1700000000000");
});

test("normalizeProduct gives one clean shape and drops unusable items", () => {
  const p = normalizeProduct(item());
  assert.equal(p.id, "123");
  assert.equal(p.name, "Test Controller & Case");
  assert.equal(p.wasPrice, 30);
  assert.equal(p.rating, 4.5);
  assert.equal(p.category, "Controllers");
  assert.equal(p.soldByWalmart, true);
  assert.equal(p.description, "Good pad");
  assert.equal(p.url, "https://www.walmart.com/ip/123");
  assert.equal(normalizeProduct(item({ stock: "Not available" })), null);
  assert.equal(normalizeProduct(item({ availableOnline: false })), null);
  assert.equal(normalizeProduct(item({ salePrice: null })), null);
  assert.equal(normalizeProduct(item({ mediumImage: "https://evil.example/x.jpg" })).image, null);
});

test("search sends the price range, enforces it, and caches the second call", async () => {
  const body = { totalResults: 2, items: [item(), item({ itemId: 124, salePrice: 80 })] };
  const { walmart, calls, advance } = setup([{ body }, { body }]);
  const first = await walmart.search({ query: "controller", maxPrice: 50, sort: "bestseller" });
  assert.equal(first.products.length, 1, "items over the limit are removed");
  assert.equal(first.cached, false);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("facet.range"), "price:[0 TO 50]");
  assert.equal(url.searchParams.get("sort"), "bestseller");
  assert.equal(calls[0].headers["WM_CONSUMER.ID"], "consumer-1");

  const second = await walmart.search({ query: "controller", maxPrice: 50, sort: "bestseller" });
  assert.equal(second.cached, true);
  assert.equal(calls.length, 1);
  assert.equal(walmart.callsToday(), 1);

  advance(2 * 3600_000);
  await walmart.search({ query: "controller", maxPrice: 50, sort: "bestseller" });
  assert.equal(calls.length, 2, "the cache expires after an hour");
});

test("search asks for the next page with start, and only when given", async () => {
  const body = { items: [item()] };
  const { walmart, calls } = setup([{ body }, { body }]);
  await walmart.search({ query: "controller", maxPrice: 50, limit: 12, start: 13 });
  assert.equal(new URL(calls[0].url).searchParams.get("start"), "13");
  await walmart.search({ query: "controller", maxPrice: 50, limit: 12 });
  assert.equal(new URL(calls[1].url).searchParams.get("start"), null, "the first page sends no start");
  assert.equal(calls.length, 2, "each page is cached on its own");
});

test("a rejected key is reported clearly and not retried", async () => {
  const { walmart, calls } = setup([{ status: 401, body: {} }]);
  await assert.rejects(() => walmart.search({ query: "x" }), error => error.code === "WALMART_ACCESS_REJECTED");
  assert.equal(calls.length, 1);
});

test("a server error is retried once", async () => {
  const { walmart, calls } = setup([{ status: 500, body: {} }, { body: { items: [item()] } }]);
  const result = await walmart.lookup(["123"]);
  assert.equal(result.products.length, 1);
  assert.equal(calls.length, 2);
});

test("without credentials nothing is called", async () => {
  const db = openDb(":memory:");
  const walmart = createWalmart({ db, fetchImpl: async () => { throw new Error("should not be called"); } });
  assert.equal(walmart.configured, false);
  await assert.rejects(() => walmart.search({ query: "x" }), error => error.code === "WALMART_NOT_CONFIGURED");
});
