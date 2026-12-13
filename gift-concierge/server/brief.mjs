// The gift brief: questionnaire answers, checked against the team's questionnaire_config.json.
// The model never receives the recipient's name or the delivery ZIP (see modelBrief).
import { deliveryGuidance, deliveryPlan, localDate } from "./delivery.mjs";

const clean = (value, limit = 300) => String(value ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, limit);

const isHidden = (q, answers) => Boolean(q.show_if) && Object.entries(q.show_if).some(([key, wanted]) => answers[key] !== wanted);
const isEmpty = value => value == null || value === "" || (Array.isArray(value) && !value.length);

/** Required questions that still have no answer, in questionnaire order. */
export function missingRequired(questionnaire, answers = {}) {
  return questionnaire.questions.filter(q => q.required && !isHidden(q, answers) && isEmpty(answers[q.id])).map(q => q.id);
}

/**
 * Validate raw answers against the questionnaire. Returns { answers, errors }.
 * With partial: true a missing required answer is not an error (the chat collects answers a few at a time).
 */
export function validateAnswers(questionnaire, raw = {}, { partial = false, today = new Date() } = {}) {
  const answers = {}, errors = {};
  for (const q of questionnaire.questions) {
    const value = raw[q.id];
    if (isHidden(q, raw)) continue;
    if (isEmpty(value)) {
      if (q.required && !partial) errors[q.id] = "Please answer this question.";
      continue;
    }
    if (q.type === "single_select") {
      const match = q.options.find(option => String(option) === String(value));
      if (match === undefined) errors[q.id] = "Please choose one of the options.";
      else answers[q.id] = match;
    } else if (q.type === "hierarchical_multi_select") {
      const valid = new Set(Object.entries(q.options).flatMap(([group, kids]) => [group, ...kids.map(k => `${group}/${k}`)]));
      answers[q.id] = [...new Set((Array.isArray(value) ? value : [value]).map(String).filter(v => valid.has(v)))].slice(0, 8);
    } else if (q.type === "integer" || q.type === "number") {
      const n = Number(value);
      const bad = !Number.isFinite(n) || (q.type === "integer" && !Number.isInteger(n)) ||
        (q.min != null && n < q.min) || (q.exclusive_min != null && n <= q.exclusive_min) || n > 100000;
      if (bad) errors[q.id] = "Please enter a valid number.";
      else answers[q.id] = n;
    } else if (q.type === "date_or_flexible") {
      if (value === "Flexible") answers[q.id] = "Flexible";
      else if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) {
        if (q.min_date === "today" && value < localDate(today)) errors[q.id] = "That date has passed. Pick a later date or choose Flexible.";
        else answers[q.id] = value;
      }
      else errors[q.id] = "Please pick a date or choose Flexible.";
    } else {
      const textValue = clean(value);
      if (q.pattern && !new RegExp(q.pattern).test(textValue)) errors[q.id] = "Please check the format.";
      else answers[q.id] = textValue;
    }
  }
  const custom = clean(raw.custom_interest, 120);
  if (custom) answers.custom_interest = custom;
  return { answers, errors };
}

/** What the model is allowed to see: no name, no ZIP, no contact details. */
export function modelBrief(answers, today = new Date()) {
  const plan = deliveryPlan(answers, today);
  const brief = {
    relationship: answers.relationship,
    age: answers.age ?? null,
    gender: answers.gender && answers.gender !== "Prefer not to specify" ? answers.gender : null,
    occasion: answers.occasion,
    interests: answers.interests ?? [],
    other_interest: answers.custom_interest ?? null,
    budget_usd: answers.budget,
    gift_type: answers.gift_type,
    bundle_size: answers.gift_type === "Curated bundle" ? answers.bundle_size ?? 3 : null,
    shopping_date: answers.shopping_day ?? null,
    needed_by: answers.delivery_deadline ?? null,
    days_left: plan.daysLeft,
    timing: answers.delivery_deadline ? deliveryGuidance(plan) : null
  };
  return Object.fromEntries(Object.entries(brief).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));
}

/** Free text from the shopper. It is passed to the model as data inside <shopper_notes>. */
export function shopperNotes(answers) {
  const parts = [];
  if (answers.preferences) parts.push(`About them: ${answers.preferences}`);
  if (answers.exclusions) parts.push(`Avoid: ${answers.exclusions}`);
  if (answers.chat_notes) parts.push(`In their own words: ${answers.chat_notes}`);
  // An email address typed into the free text never reaches the model (step 22's check).
  return parts.join("\n").replace(/[^\s<>@]+@[^\s<>@]+\.[a-z]{2,}/gi, "[email removed]");
}

/** "Fashion & accessories/Streetwear" -> "streetwear fashion gift". Used by the rule-based fallback. */
export function searchTerm(interestPath) {
  const [group, child] = interestPath.split("/");
  const words = (child ? `${child} ${group}` : group).replace(/&/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return `${words} gift`;
}

export const interestLabel = path => path.split("/").pop();

/**
 * Things the shopper asked to avoid, as phrases. "headsets, digital watch" is two phrases: any headset,
 * and watches that are digital. A phrase matches a product only when all of its words do, so avoiding
 * digital watches leaves analog ones alone.
 */
/** The small words a phrase to avoid leaves out (also used by the preference card's view, step 31). */
export const PHRASE_SKIP = new Set(["no", "not", "avoid", "please", "the", "and", "any", "items", "gifts", "gift", "already", "has",
  "have", "owns", "to", "do", "want", "none", "nothing", "a", "an", "of", "or", "with", "for", "that", "anything", "things", "stuff", "more"]);
export function exclusionPhrases(answers, extra = []) {
  const skip = new Set(["no", "not", "avoid", "please", "the", "and", "any", "items", "gifts", "gift", "already", "has",
    "have", "owns", "to", "do", "want", "none", "nothing", "a", "an", "of", "or", "with", "for", "that", "anything", "things", "stuff", "more"]);
  const textValue = [answers.exclusions, ...extra].filter(Boolean).join(",").toLowerCase();
  const phrases = textValue.split(/[,;\n]/)
    .map(part => (part.match(/[a-z0-9]+/g) || []).filter(word => word.length > 2 && !skip.has(word)))
    .filter(words => words.length);
  const seen = new Set();
  return phrases.filter(words => { const key = words.join(" "); if (seen.has(key)) return false; seen.add(key); return true; });
}

const COMPOUND_ENDS = ["watch"];
/** The phrase a product falls under, or null. */
export function matchesExclusion(product, phrases) {
  if (!phrases.length) return null;
  const haystack = new Set(`${product.name} ${product.category ?? ""} ${product.brand ?? ""}`.toLowerCase().match(/[a-z0-9]+/g) || []);
  // A compound that names the kind by its ending is that kind too: a "wristwatch" or "smartwatches" is a watch (step 32).
  for (const word of [...haystack]) for (const end of COMPOUND_ENDS) if (word.length > end.length && new RegExp(`${end}(es|s)?$`).test(word)) haystack.add(end);
  const has = word => haystack.has(word) || haystack.has(word.replace(/s$/, "")) || haystack.has(word + "s") || haystack.has(word.replace(/es$/, ""));
  const hit = phrases.find(words => words.every(has));
  return hit ? hit.join(" ") : null;
}

const BANNED = /\b(wine|beer|whiskey|whisky|vodka|tequila|liquor|bourbon|cigarette|cigar|tobacco|vape|vaping|nicotine|ammo|ammunition|firearm|rifle|pistol|handgun|shotgun)\b/i;
/** Categories the concierge never recommends (Walmart API terms; recipients may be minors). */
export const isBannedProduct = product => BANNED.test(`${product.name} ${product.categoryPath ?? ""}`);
