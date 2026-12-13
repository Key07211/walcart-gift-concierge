// Step 34: the gift rules, in one pure module, used by the story builder (step 33) and by live chats, so a story and a
// live chat can never disagree. Season words for the wrong occasion, a stated age range that leaves the recipient out,
// and things that are not a gift on their own are hidden in live chats; thin reviews only lower an item's place.

// What an item is, in a word or two, read from its name (first match wins, so the specific comes before the general),
// then from its Walmart category. Titles and reasons are built from these, so they say what is actually in a bundle.
// (Moved here from agent.mjs in step 34, so this module needs nothing else; agent.mjs re-exports itemKind.)
export const KINDS = [
  [/mouse pad|desk mat/i, "mouse pad"], [/gaming mouse|\bmouse\b/i, "gaming mouse"], [/keyboard/i, "keyboard"], [/controller/i, "controller"],
  // Toys before clothing: a plush doll "with shoes" is a plush toy.
  [/headset|headphone|earbud/i, "headphones"], [/plush|stuffed/i, "plush toy"], [/\bdolls?\b/i, "doll"], [/watch ?band|watch strap|replacement band/i, "watch band"], [/\b(wrist)?watch(es)?\b/i, "watch"],
  [/hoodie|sweatshirt|pullover/i, "hoodie"],
  [/sneaker|\bshoes?\b|trainer|slip[- ]on/i, "sneakers"], [/beanie|\bhat\b|\bcap\b/i, "beanie"], [/jacket|\bcoat\b/i, "jacket"],
  [/t-shirt|\btee\b|\bshirt\b/i, "shirt"], [/foot care/i, "foot care set"], [/\bsocks?\b/i, "socks"], [/backpack/i, "backpack"], [/crossbody|sling|\bbag\b|tote/i, "bag"], [/wallet/i, "wallet"],
  // Skincare before fragrance: a "fragranced skincare set" is a skincare set.
  [/body spray|body mist/i, "body spray"], [/skin ?care|\bskin\b.*\bkit\b/i, "skincare set"], [/cologne|eau de toilette|eau de parfum|perfume|fragrance/i, "fragrance"],
  [/body wash|shower gel/i, "body wash"], [/lotion|body butter|body cream/i, "lotion"], [/serum/i, "serum"], [/face mask|sheet mask|\bmasks?\b/i, "face masks"],
  [/bath bomb/i, "bath bombs"], [/epsom|bath soak|bath salt|mineral bath/i, "bath soak"], [/lip balm|lip butter|lip oil/i, "lip care"], [/advent calendar/i, "beauty advent calendar"],
  [/skin ?care/i, "skincare set"], [/\bbath\b|\bspa\b/i, "bath set"], [/foot care|\bfoot\b/i, "foot care set"],
  [/watercolou?r|paint/i, "paint set"], [/marker/i, "markers"], [/crayon/i, "crayons"], [/colored pencil|pencils|drawing|sketch/i, "drawing set"],
  [/coloring book|activity book|sticker book/i, "activity book"], [/bead|bracelet making|jewelry making/i, "jewelry-making kit"], [/slime/i, "slime kit"],
  [/sticker/i, "stickers"], [/terrarium/i, "terrarium kit"], [/craft/i, "craft kit"],
  [/magnetic tiles|building|blocks|\blego\b/i, "building set"], [/playset|play set/i, "playset"], [/puzzle/i, "puzzle"], [/\btoy\b|\btoys\b/i, "toy"],
  [/necklace/i, "necklace"], [/bracelet/i, "bracelet"], [/earring/i, "earrings"], [/candle/i, "candle"], [/\bmug\b|tumbler/i, "mug"],
  [/blanket|\bthrow\b/i, "blanket"], [/journal|notebook/i, "journal"], [/\bbook\b/i, "book"]
];
export const KIND_NAMES = new Set(KINDS.map(([, kind]) => kind));
const cleanCategory = c => String(c ?? "").replace(/^(shop all|all)\s+/i, "").replace(/\b(mens|men's|womens|women's|premium|walmart|adult)\b/gi, "").replace(/\s+/g, " ").trim().toLowerCase();
export function itemKind(p) {
  // The name first; then the same words in Walmart's category ("Winter Beauty Skincare" is a skincare set); then the category as it is.
  for (const text of [p.name, p.category]) for (const [pattern, kind] of KINDS) if (pattern.test(text ?? "")) return kind;
  return cleanCategory(p.category) || "gift";
}

/** Words that make a product a Christmas-season product; only a Christmas gift may have them. */
// "christma": sellers' misspellings ("Christma Gift Set") are Christmas items too.
export const SEASON = /\b(holiday|holidays|christmas|christma|xmas|festive|merry|advent|santa|stockings?)\b/i;
/**
 * Things that are not a gift on their own: a replacement band for a watch, refills, spare parts. itemKind's "watch band"
 * first; the pattern extends it to straps, refills and replacement parts.
 */
// "Replacement Brush Heads": one word may stand between "replacement" and the part (step 34).
export const NOT_ON_ITS_OWN = /\b(watch ?straps?|replacement (?:[a-z]+ )?(bands?|straps?|parts?|heads?|filters?|cartridges?|pads?|tips?)|refills?|refill packs?|spare parts?)\b/i;
/** Fewer reviews than this is thin (step 34, L-4). */
export const THIN_REVIEWS = 10;

/**
 * The ages a product names, in years, or null: "Ages 3-5", "Ages 6+", "3-5 years", "for ages 8 to 12", "18 months+".
 * Returns { min, max } (max null when open-ended).
 */
export function statedAges(name) {
  const text = String(name ?? "");
  const unit = u => (/^m/i.test(u ?? "") ? 1 / 12 : 1);
  let m = /\bages?\s*(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(months?|mos?|years?|yrs?)?/i.exec(text);
  if (m) return { min: Number(m[1]) * unit(m[3]), max: Number(m[2]) * unit(m[3]) };
  m = /\bages?\s*(\d{1,2})\s*(months?|mos?|years?|yrs?)?\s*(\+|and up|& up)/i.exec(text);
  if (m) return { min: Number(m[1]) * unit(m[2]), max: null };
  m = /\b(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(months?|mos?|years?|yrs?|y\/o)\b/i.exec(text);
  if (m) return { min: Number(m[1]) * unit(m[3]), max: Number(m[2]) * unit(m[3]) };
  m = /\b(\d{1,2})\s*(months?|mos?|years?|yrs?)\s*(\+|and up|& up|and older)/i.exec(text);
  if (m) return { min: Number(m[1]) * unit(m[2]), max: null };
  // Round 2 (R3): the "year old" forms. A list ("Gifts for 5 6 7 8 9 Year Old"): its lowest to its highest; a floor
  // ("3+ Year Old", "3+ Year"); one age ("for 3 Year Old Girl"): that age, one year either side.
  m = /\b((?:\d{1,2}[\s,/&]+(?:and\s+)?)+\d{1,2})\s*(?:years?|yrs?)[\s-]*olds?\b/i.exec(text);
  if (m) { const ns = m[1].match(/\d{1,2}/g).map(Number); return { min: Math.min(...ns), max: Math.max(...ns) }; }
  m = /\b(\d{1,2})\s*\+\s*(?:years?|yrs?)\b/i.exec(text);
  if (m) return { min: Number(m[1]), max: null };
  m = /\b(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*olds?\b/i.exec(text);
  if (m) return { min: Math.max(0, Number(m[1]) - 1), max: Number(m[1]) + 1 };
  return null;
}
const knownAge = age => (age != null && age !== "" && Number.isFinite(Number(age)) ? Number(age) : null);

/** The Christmas-season word in the name ("Festive"), when the occasion is not Christmas; otherwise null. */
export function seasonMismatch(product, occasion) {
  if (occasion === "Christmas") return null;
  return SEASON.exec(String(product?.name ?? ""))?.[0] ?? null;
}
/**
 * The ages ({ min, max }, and "said" when a word gave them) when they leave the recipient out; null otherwise, and always
 * null for an unknown age. A stated range that leaves them out decides; so does a bounded one that includes them. Otherwise (round 2, R3) the words: "toddler", "baby",
 * "infant", "newborn" are for 5 and under; "adult(s)" for 13 and over; "for kids", "for children" for under 16.
 */
const BABY_WORDS = /(?<![a-z])(toddlers?|baby|babies|infants?|newborns?)(?![a-z])/i;
const ADULT_WORDS = /(?<![a-z])adults?(?![a-z])/i;
const KID_WORDS = /(?<![a-z])for (kids|children)(?![a-z])/i;
const YOUNG_WORDS = /(?<![a-z])(kids?|child|children|girls?|boys?|teens?|youth|all ages)(?![a-z])/i;
export function ageMismatch(product, age) {
  const years = knownAge(age);
  if (years == null) return null;
  const name = String(product?.name ?? "");
  const ages = statedAges(name);
  if (ages && (years < ages.min || (ages.max != null && years > ages.max))) return ages;
  // A bounded range that includes the recipient decides; an open floor ("Toddlers 3+ Year") leaves the words to speak.
  if (ages && ages.max != null) return null;
  let m = BABY_WORDS.exec(name);
  if (m && years > 5) return { min: 0, max: 5, said: m[0] };
  // A name that names both ("for Kids & Adults", "All Ages") is for both.
  const adult = ADULT_WORDS.exec(name), young = YOUNG_WORDS.test(name);
  if (adult && !young && years < 13) return { min: 13, max: null, said: adult[0] };
  m = KID_WORDS.exec(name);
  if (m && !adult && !/(?<![a-z])all ages(?![a-z])/i.test(name) && years >= 16) return { min: 0, max: 15, said: m[0] };
  return null;
}

// Round 2 (R2): a product made for the other gender. Word edges are letters, so "Women's" never reads as "men's".
const FOR_MEN = /(?<![a-z])(for men|men'?s|men\+care|for him|for boys|boys')(?![a-z])/i;
const FOR_WOMEN = /(?<![a-z])(for women|women'?s|ladies|for her|for girls|girls')(?![a-z])/i;
const NAMES_WOMEN = /(?<![a-z])(wom[ae]n'?s?|ladies|lady|girls?'?s?|for her|unisex)(?![a-z])/i;
const NAMES_MEN = /(?<![a-z])(m[ae]n'?s?|men\+care|boys?'?s?|for him|unisex)(?![a-z])/i;
/**
 * The words that make a product for men or boys when the recipient is "Female" (or for women or girls when "Male"),
 * unless the name also names the recipient's side or unisex. Any other or unknown gender: null.
 */
export function genderMismatch(product, gender) {
  const name = String(product?.name ?? "");
  if (gender === "Female") { const m = FOR_MEN.exec(name); return m && !NAMES_WOMEN.test(name) ? m[0] : null; }
  if (gender === "Male") { const m = FOR_WOMEN.exec(name); return m && !NAMES_MEN.test(name) ? m[0] : null; }
  return null;
}
/** A watch band, strap, refill or replacement part: not a gift on its own. */
export const notAGiftAlone = product => itemKind(product ?? {}) === "watch band" || NOT_ON_ITS_OWN.test(String(product?.name ?? ""));
/** Fewer than 10 reviews; a rating with no count is thin too. */
export const thinReviews = product => !(Number(product?.reviews) >= THIN_REVIEWS);
/** The first hard rule that applies, as a word for the tallies (season, age, gender, accessory), or null. */
export function whyNot(product, { occasion, age, gender } = {}) {
  if (seasonMismatch(product, occasion)) return "season";
  if (ageMismatch(product, age)) return "age";
  if (genderMismatch(product, gender)) return "gender";
  if (notAGiftAlone(product)) return "accessory";
  return null;
}
/** The words whyNot answers with, so a tally can tell them from the shopper's own words to avoid. */
export const RULE_WORDS = new Set(["season", "age", "gender", "accessory"]);
