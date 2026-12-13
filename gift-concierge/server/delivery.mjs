// Timing: what the "needed by" date means for the search.
// Walmart's Affiliate API gives no arrival date for a ZIP, so we work from the signals it does give
// (who sells the item, whether stores carry it, two-day eligibility, pre-order) and never promise a date.

const DAY = 86_400_000;
const pad = n => String(n).padStart(2, "0");

/** Local calendar date as YYYY-MM-DD. */
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const utc = iso => Date.parse(`${iso}T00:00:00Z`);
const shift = (iso, days) => new Date(utc(iso) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (fromIso, toIso) => Math.round((utc(toIso) - utc(fromIso)) / DAY);

function nthSunday(year, month, n) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const day = 1 + ((7 - first.getUTCDay()) % 7) + (n - 1) * 7;
  return `${year}-${pad(month)}-${pad(day)}`;
}

const HOLIDAYS = {
  "christmas": year => `${year}-12-25`,
  "valentine's day": year => `${year}-02-14`,
  "mother's day": year => nthSunday(year, 5, 2),
  "father's day": year => nthSunday(year, 6, 3)
};

/** For occasions that fall on a fixed day: the next such day and the day before it (when the gift should be in hand). */
export function occasionDate(occasion, today = new Date()) {
  const rule = HOLIDAYS[String(occasion ?? "").toLowerCase()];
  if (!rule) return null;
  const now = localDate(today), year = today.getFullYear();
  let date = rule(year);
  if (shift(date, -1) < now) date = rule(year + 1);
  const needBy = shift(date, -1);
  const label = new Date(utc(needBy)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  return { date, needBy, label };
}

/** The day the shopper is shopping. A demo story carries its own date so its timing plays out as written. */
export const shoppingDate = (answers, today = new Date()) => /^\d{4}-\d{2}-\d{2}$/.test(answers?.shopping_day ?? "") ? answers.shopping_day : localDate(today);

/** How much time there is. rush: a week or less; soon: up to two weeks. */
export function deliveryPlan(answers, today = new Date()) {
  const deadline = answers?.delivery_deadline;
  if (!deadline || deadline === "Flexible" || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return { neededBy: null, daysLeft: null, urgency: "flexible" };
  const daysLeft = daysBetween(shoppingDate(answers, today), deadline);
  return { neededBy: deadline, daysLeft, urgency: daysLeft <= 7 ? "rush" : daysLeft <= 14 ? "soon" : "relaxed" };
}

/** Whether an item is a reasonable bet for the time left. Unknown signals (older saved items) pass. */
export function arrivesInTime(product, urgency) {
  if (urgency === "rush") {
    if (product.preOrder === true || product.soldByWalmart === false) return false;
    return product.inStores !== false || product.twoDay === true;
  }
  if (urgency === "soon") return product.preOrder !== true;
  return true;
}

/** One sentence for the model's brief. */
export function deliveryGuidance(plan) {
  if (plan.urgency === "rush") return `Only ${Math.max(0, plan.daysLeft)} day(s) left. Search results already leave out marketplace sellers, pre-orders and items stores do not carry. Say the gift can also be picked up in store when a store is nearby.`;
  if (plan.urgency === "soon") return `${plan.daysLeft} days left. Prefer items sold by Walmart and marked two_day or in_stores; pre-orders are left out.`;
  if (plan.urgency === "relaxed") return `${plan.daysLeft} days left: no delivery pressure.`;
  return "The date is flexible.";
}

/** What the page shows next to the results. The store comes from the shopper's ZIP and is never sent to the model. */
export function deliveryNote(plan, store = null) {
  const date = plan.neededBy ? new Date(utc(plan.neededBy)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : null;
  let text;
  if (plan.urgency === "rush") text = `${Math.max(0, plan.daysLeft)} day${plan.daysLeft === 1 ? "" : "s"} until ${date}. These are sold by Walmart and carried in stores, so pickup is an option.`;
  else if (plan.urgency === "soon") text = `${plan.daysLeft} days until ${date}. We favoured items sold by Walmart and left out pre-orders.`;
  else if (plan.urgency === "relaxed") text = `${plan.daysLeft} days until ${date}: plenty of time for standard delivery.`;
  else text = "Your date is flexible, so nothing was left out for timing.";
  return { ...plan, text, store, disclaimer: "Walmart confirms the delivery date at checkout." };
}
