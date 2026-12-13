import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { openDb } from "../server/db.mjs";
import { validateAnswers } from "../server/brief.mjs";
import { bundleReasonFor, bundleTitleFor, composeBundles, itemKind, topUpBundles } from "../server/agent.mjs";
import { createRunContext } from "../server/tools.mjs";

const questionnaire = JSON.parse(fs.readFileSync(new URL("../../questionnaire_config.json", import.meta.url), "utf8"));
const inDays = n => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
let nextId = 9000;
const item = (name, brand, category, price = 12, over = {}) => ({ id: String(nextId++), name, brand, category, price, rating: 4.5, reviews: 100, ...over });
const answers = { gift_type: "Either" };
const kinds = b => b.items.map(itemKind);

test("rule 1: no brand twice, no category twice when there are several interests, never two versions of one product", () => {
  const label = p => (/watch/i.test(p.name) ? "Watches" : /hoodie|sneaker/i.test(p.name) ? "Streetwear" : "Fragrances");
  const candidates = [
    item("No Boundaries Oversized Fleece Hoodie, Gray", "No Boundaries", "Mens Hoodies", 20, { rating: 4.9, reviews: 9000 }),
    item("No Boundaries Oversized Fleece Hoodie, Black", "No Boundaries", "Mens Hoodies", 20, { rating: 4.9, reviews: 9000 }),
    item("Athletic Works Pullover Hoodie", "Athletic Works", "Mens Hoodies", 15),
    item("Lee Men's Specter Sneaker", "Lee", "Mens Casual Sneakers", 18),
    item("Casio Men's Analog Watch", "Casio", "Mens Everyday Watches", 15),
    item("Armitron Sport Watch", "Armitron", "Mens Sport Watches", 14),
    item("Kenneth Cole Fragrance Mini Set", "Kenneth Cole", "Cologne Gift Sets", 16)
  ];
  const made = composeBundles({ candidates, count: 3, answers, budget: 50, used: new Set(), labelFor: label, interests: ["Streetwear", "Watches", "Fragrances"] });
  assert.ok(made.length >= 1);
  for (const b of made) {
    assert.equal(new Set(b.items.map(p => p.brand)).size, b.items.length, "no brand twice");
    assert.equal(new Set(b.items.map(p => p.category)).size, b.items.length, "no category twice with several interests");
    assert.ok(b.total <= 50);
  }
  const all = made.flatMap(b => b.items.map(p => p.id));
  assert.equal(new Set(all).size, all.length, "no item in two bundles");

  // One interest (skincare): the same category is fine, but not the same brand or two scents of one product.
  const skincare = [
    item("Bundle of eos Shea Butter Lotion & Body Wash, Vanilla", "eos", "All Body Wash", 10, { rating: 4.9, reviews: 5000 }),
    item("Bundle of eos Shea Butter Lotion & Body Wash, Coconut", "eos", "All Body Wash", 10, { rating: 4.9, reviews: 5000 }),
    item("Bundle of eos Shea Butter Lotion and Cream, Vanilla", "eos.", "All Body Wash", 10, { rating: 4.9, reviews: 5000 }),
    item("Dove Deep Moisture Body Wash", "Dove", "All Body Wash", 8),
    item("Olay Ultra Moisture Body Wash", "Olay", "All Body Wash", 9),
    item("Neutrogena Hydro Boost Serum", "Neutrogena", "Facial Serums", 18)
  ];
  const single = composeBundles({ candidates: skincare, count: 2, answers, budget: 50, used: new Set(), labelFor: () => "Skincare", interests: ["Skincare"] });
  assert.ok(single.length >= 1);
  for (const b of single) {
    const lead = b.items.map(p => p.name.toLowerCase().split(/\s+/).slice(0, 4).join(" "));
    assert.equal(new Set(lead).size, lead.length, "never two versions of one product");
    assert.equal(new Set(b.items.map(p => p.brand.toLowerCase())).size, b.items.length);
    assert.ok(b.items.filter(p => p.category === "All Body Wash").length >= 2 || b.items.length === 2, "the same category is allowed with one interest");
  }
});

test("rule 2: a bundle covers different interests and the next one prefers a combination not used yet", () => {
  const interests = ["Gaming", "Streetwear", "Watches", "Fragrances"];
  const kindsFor = { Gaming: "Gaming Mouse", Streetwear: "Hoodie", Watches: "Analog Watch", Fragrances: "Cologne" };
  const candidates = interests.flatMap(label => [1, 2, 3].map(n => item(`${kindsFor[label]} model ${label} ${n}`, `${label} brand ${n}`, `${label} category ${n}`, 10)));
  const labelFor = p => interests.find(l => p.name.includes(` ${l} `));
  const existing = [{ items: [candidates[0], candidates[3], candidates[6]] }];  // the agent's: gaming, streetwear, watches
  const made = composeBundles({ candidates: candidates.filter(p => !existing[0].items.includes(p)), count: 2, answers, budget: 50, used: new Set(), labelFor, existing, interests });
  assert.equal(made.length, 2);
  for (const b of made) assert.equal(new Set(b.labels).size, b.items.length, "one item per interest");
  const combos = [existing[0].items.map(labelFor), ...made.map(b => b.labels)].map(ls => [...ls].sort().join("|"));
  assert.equal(new Set(combos).size, combos.length, "each bundle a combination not used before");
  assert.ok(made[0].labels.includes("Fragrances"), "the interest the shown bundles left out comes first");
});

test("rule 3: titles and reasons name every kind of item, and differ from one another", () => {
  const sneakers = item("Lee Men's Specter Sneaker", "Lee", "Mens Casual Sneakers");
  const fragrance = item("Kenneth Cole Fragrance Mini Set", "Kenneth Cole", "Cologne Gift Sets");
  const watch = item("Casio Men's Analog Watch", "Casio", "Mens Everyday Watches");
  const taken = new Set();
  const title = bundleTitleFor([sneakers, fragrance], taken);
  assert.match(title, /sneakers/i); assert.match(title, /fragrance/i);
  taken.add(title);
  const again = bundleTitleFor([sneakers, fragrance], taken);
  assert.notEqual(again, title);
  assert.match(again, /sneakers/i); assert.match(again, /fragrance/i);
  const three = bundleTitleFor([watch, sneakers, fragrance], new Set());
  for (const k of ["watch", "sneakers", "fragrance"]) assert.match(three, new RegExp(k, "i"));
  const reason = bundleReasonFor([watch, sneakers, fragrance], ["Watches", "Streetwear", "Fragrances"], 50);
  for (const k of ["watch", "sneakers", "fragrance", "watches, streetwear and fragrances", "$50"]) assert.ok(reason.toLowerCase().includes(k.toLowerCase()), `${k} in "${reason}"`);
  const trio = [item("Dove Body Wash", "Dove", "Body Wash"), item("Olay Body Wash", "Olay", "Body Wash"), item("Nivea Body Wash Gel", "Nivea", "Body Wash")];
  assert.equal(bundleTitleFor(trio, new Set()), "Body wash trio from three brands");
  assert.ok(![title, again, three].some(t => /well-rated|crowd favorites|top-rated/i.test(t)), "no generic names");
});

test("rule 4: when the variety rules leave too few items, fewer bundles come back and no rule is bent", async () => {
  // Every candidate is from one brand: nothing can be bundled with anything.
  const sameBrand = Array.from({ length: 12 }, (_, i) => item(`Acme gadget number ${i}`, "Acme", `Kind ${i}`, 8));
  assert.deepEqual(composeBundles({ candidates: sameBrand, count: 4, answers, budget: 50, used: new Set(), labelFor: () => "Gaming", interests: ["Gaming", "Watches"] }), []);

  // In a chat: the next page is searched first, and if it too is all one brand, the set stays below target.
  const db = openDb(":memory:");
  const userId = Number(db.prepare("INSERT INTO users (name) VALUES ('T')").run().lastInsertRowid);
  const { answers: brief } = validateAnswers(questionnaire, { relationship: "Friend", occasion: "Birthday", interests: ["Gaming/Accessories", "Fashion & accessories/Watches"],
    budget: 50, gift_type: "Either", delivery_zip: "94704", delivery_deadline: inDays(30) });
  const sessionId = Number(db.prepare("INSERT INTO gift_sessions (user_id, brief_json) VALUES (?, ?)").run(userId, JSON.stringify(brief)).lastInsertRowid);
  const calls = [];
  const walmart = { async search({ query, start }) { calls.push(start); return { products: Array.from({ length: 6 }, (_, i) => ({ ...item(`Acme ${query} ${start} ${i}`, "Acme", `Kind ${start}-${i}`, 9),
    image: "x", thumbnail: "x", url: "u", soldByWalmart: true, inStores: true, twoDay: true, preOrder: false, flags: [] })) }; } };
  const ctx = createRunContext({ db, walmart, momentum: {}, trendTable: [], session: { id: sessionId, userId, recipientId: null, answers: brief }, limits: {} });
  const top = { ...item("Logitech Wireless Gaming Mouse", "Logitech", "PC Gaming Mice", 30), image: "x", thumbnail: "x", url: "u" };
  ctx.remember([top], true);
  const payload = { topPick: { product: top }, alternatives: [], bundles: [], reserve: { singles: [], bundles: [] } };
  await topUpBundles(ctx, payload);
  assert.ok(calls.some(start => start > 1), "the next page was tried first");
  assert.equal(payload.bundles.length, 0, "nothing that breaks the rules");
  assert.equal(payload.reserve.bundles.length, 0);
});

test("rule 1, kinds: with several interests a watch and a watch band never share a bundle, and the title calls a band a band", () => {
  const label = p => (/watch/i.test(p.name) ? "Watches" : "Streetwear");
  const candidates = [
    item("22mm Silicone Replacement Watch Band, Black", "Strapco", "Watch Bands", 9, { rating: 4.9, reviews: 4000 }),
    item("Casio Men's Digital Watch", "Casio", "Mens Sport Watches", 20, { rating: 4.8, reviews: 3000 }),
    item("Lee Men's Low-Top Sneaker", "Lee", "Mens Casual Sneakers", 18),
    item("U.S. Polo Assn. Full Zip Hoodie", "U.S. Polo Assn.", "Mens Hoodies", 19)
  ];
  const made = composeBundles({ candidates, count: 2, answers, budget: 50, used: new Set(), labelFor: label, interests: ["Watches", "Streetwear"] });
  assert.ok(made.length >= 1);
  for (const b of made) assert.ok(!(kinds(b).includes("watch") && kinds(b).includes("watch band")), `not both in "${bundleTitleFor(b.items, new Set())}"`);
  const band = made.find(b => kinds(b).includes("watch band"));
  if (band) assert.match(bundleTitleFor(band.items, new Set()), /watch band/i);
});
