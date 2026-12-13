// Step 24: where the words go on a greeting card, one rule for the drawn card and the page preview alike.
// All numbers are on the 1080 x 1440 drawing. The words sit in a zone from the card's own textTop (where its picture
// leaves the paper blank) down to 0.85 of the height with a From line, 0.875 without; 84% of the width; Georgia from 46
// down by 2 until the block fits, never below 20; the block centred in the zone. A block too long even at 20 starts at
// the zone's top and loses its last lines (the last one kept ends in "…"): the words never go above textTop and never
// reach the From line.
export const CARD = { width: 1080, height: 1440, textWidth: 0.84, lineHeight: 1.42, maxSize: 46, minSize: 20, step: 2,
  bottomWithFrom: 0.85, bottomWithout: 0.875, fromY: 0.88, markY: 0.937, defaultTextTop: 0.64 };

export const cardFontFor = size => `${size}px Georgia, "Times New Roman", serif`;

/** Lines for a text at a size: each paragraph (a line break the shopper typed) wrapped at word boundaries. */
export function wrapWords(text, size, measure, maxWidth = CARD.width * CARD.textWidth) {
  const lines = [];
  for (const paragraph of String(text ?? "").split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next, size) > maxWidth) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * The layout: { size, lines, top, lineHeight, zoneTop, zoneBottom } in drawing pixels. measure(text, size) gives a
 * line's width at a font size (a canvas's measureText in the page; any stand-in in tests).
 */
export function cardTextLayout({ text, hasFrom = false, textTop = CARD.defaultTextTop, measure, stickers = false }) {
  const top = Number.isFinite(Number(textTop)) ? Number(textTop) : CARD.defaultTextTop;
  // Step 29: with a sticker set the zone ends at 0.85 even without a From line, above the bottom-right stickers.
  const zoneTop = CARD.height * top, zoneBottom = CARD.height * (hasFrom || stickers ? CARD.bottomWithFrom : CARD.bottomWithout);
  const room = zoneBottom - zoneTop;
  let size = CARD.maxSize, lines = wrapWords(text, size, measure);
  while (lines.length * size * CARD.lineHeight > room && size > CARD.minSize) {
    size = Math.max(CARD.minSize, size - CARD.step);
    lines = wrapWords(text, size, measure);
  }
  const lineHeight = size * CARD.lineHeight;
  const fits = Math.max(1, Math.floor(room / lineHeight));
  if (lines.length > fits) {
    // Too long even at the smallest size: keep what fits; the last kept line says there was more.
    lines = lines.slice(0, fits);
    let last = lines[fits - 1];
    while (last && measure(`${last}…`, size) > CARD.width * CARD.textWidth) last = last.replace(/\s*\S+$/, "");
    lines[fits - 1] = `${last}…`;
  }
  const blockHeight = lines.length * lineHeight;
  return { size, lines, top: zoneTop + (room - blockHeight) / 2, lineHeight, zoneTop, zoneBottom };
}

// ---- Step 29: the From line's size, and a card inside a thick frame.
export const FROM = { maxSize: 40, minSize: 24, step: 2, width: 0.84 };
export const fromFontFor = size => `italic ${size}px Georgia, "Times New Roman", serif`;

/**
 * The From line: from the smaller of 40 and the words' size, down by 2 until it fits its allowed width (a fraction of
 * the card: 0.84, or the sticker set's fromWidth), never below 24. Still too wide at 24: it stays at 24 and is squeezed
 * into the width, as the drawing always did (squeeze < 1). measure(text, size) measures the italic From font.
 * Returns { size, maxWidth (drawing px), width (drawing px, as drawn), squeeze }.
 */
export function fromLineLayout({ from, wordsSize = FROM.maxSize, maxFraction = FROM.width, measure }) {
  const maxWidth = CARD.width * maxFraction;
  let size = Math.min(FROM.maxSize, wordsSize);
  while (measure(from, size) > maxWidth && size - FROM.step >= FROM.minSize) size -= FROM.step;
  if (size > FROM.minSize && measure(from, size) > maxWidth) size = FROM.minSize;
  const natural = measure(from, size);
  const squeeze = natural > maxWidth ? maxWidth / natural : 1;
  return { size, maxWidth, width: Math.min(natural, maxWidth), squeeze };
}

/**
 * A thick frame's opening [left, top, right, bottom] (fractions of the card) -> where the whole card face goes, smaller
 * and keeping its shape, so that it covers the opening: { x, y, w, h } in fractions of the card (w === h, since the
 * face keeps 3:4 on a 3:4 card), and the clip (the opening itself). The canvas drawing and the page preview both use it.
 */
export function frameFace(opening) {
  const [l, t, r, b] = opening;
  const s = Math.max(r - l, b - t);
  return { x: (l + r) / 2 - s / 2, y: (t + b) / 2 - s / 2, w: s, h: s, clip: { x: l, y: t, w: r - l, h: b - t } };
}