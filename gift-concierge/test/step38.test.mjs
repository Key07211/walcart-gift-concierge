// Step 38: a phone layout. What can be checked without a browser: the phone rules live in one block at the end of the
// stylesheet, behind max-width 600px; the viewport tag still lets a visitor pinch to zoom; fields are 16 px on a phone;
// the page's phone behaviour is gated on the same width. The layout itself is checked in headless Chrome (see the notes).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const css = fs.readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../web/app.js", import.meta.url), "utf8");

/** The block that starts at the "Step 38: phones" heading, up to its closing brace. */
function phoneBlock() {
  const at = css.indexOf("/* Step 38: phones");
  assert.ok(at > 0, "the heading is there");
  const open = css.indexOf("@media (max-width: 600px) {", at);
  assert.ok(open > at, "a max-width 600px block follows the heading");
  let depth = 0, i = css.indexOf("{", open);
  for (; i < css.length; i++) { if (css[i] === "{") depth++; else if (css[i] === "}" && --depth === 0) break; }
  return { at, open, end: i, body: css.slice(css.indexOf("{", open) + 1, i) };
}

test("the phone rules are one block at the end of the stylesheet, behind max-width 600px", () => {
  const block = phoneBlock();
  assert.equal(css.slice(block.end + 1).trim(), "", "nothing after it");
  assert.equal(css.slice(block.at).match(/@media/g).length, 1, "one media query, no other widths inside it");
  // The rules the step needs are there.
  for (const needle of ["100dvh", "font-size: 16px", ".wm-top", ".site-header", ".chips.quick", ".trend-pop", ".toast", ".more-window", ".session-list.scrolling",
    '.door-tabs button[data-side="both"]', "--per: 3.5", ".strip-arrow { display: none; }"]) assert.ok(block.body.includes(needle), needle);
});

test("pinch zoom stays: the viewport tag has no maximum-scale and does not turn off user scaling", () => {
  const tag = html.match(/<meta name="viewport" content="([^"]+)">/)?.[1];
  assert.ok(tag, "a viewport tag");
  assert.match(tag, /width=device-width/);
  assert.doesNotMatch(tag, /maximum-scale|user-scalable\s*=\s*(no|0)/i);
});

test("on a phone every field is 16 px; the 100vh fallbacks outside the block are unchanged", () => {
  const { body } = phoneBlock();
  assert.match(body, /input:not\(\[type="checkbox"\]\)[^{]*, select:not\(\[data-none\]\), textarea:not\(\[data-none\]\) \{ font-size: 16px; \}/);
  const before = css.slice(0, phoneBlock().at);
  assert.match(before, /dialog\.sheet \{[^}]*height: 100vh; max-height: 100vh;/, "the desktop sheet keeps 100vh");
  assert.match(before, /body \{[^}]*min-height: 100vh;/);
});

test("the page's phone behaviour is gated on the same width", () => {
  assert.ok(app.includes('matchMedia("(max-width: 600px)")'));
  assert.match(app, /const doorShown = door => \(onPhone\(\) && door === "both" \? "single" : door\);/);
  assert.ok(app.includes("if (!onPhone()) { if (trendPop) closeTrendPop(); return; }"), "the tip's tap handling does nothing on a desktop");
  assert.ok(app.includes('app.querySelector(onPhone() ? ".composer-wrap" : ".composer-wrap .composer")'), "the gift box sits above the whole bottom block on a phone only");
});
