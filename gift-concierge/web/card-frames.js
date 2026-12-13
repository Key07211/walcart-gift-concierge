// Step 28: the greeting card's optional border. One function draws it on a canvas; the downloaded, copied, emailed and
// saved cards and the page preview all use it. Order on the card: picture, then border, then the words, From line and
// mark. The list of borders comes from web/assets/cards/frames.json (through /api/themes); "drawn" borders are drawn
// here in a named style, "image" borders are a transparent 1080x1440 PNG laid over the whole card.
// Measures are on the 1080x1440 drawing and scale with the canvas. Drawn borders stay within 48 px of the edge, so they
// never reach the words, the From line or the mark (step 24's layout).

export const FRAME_STYLES = ["line", "double", "gold", "corners"];
const NAVY = "0, 30, 96";
const GOLD = "#bf9426", GOLD_SOFT = "rgba(191, 148, 38, 0.8)";

/** A thick frame (step 29): an image border with an opening; the whole card goes inside it, smaller. */
export const isThickFrame = frame => frame?.kind === "image" && Array.isArray(frame.opening);

const images = new Map();  // url -> Promise<HTMLImageElement>
/** A border or sticker picture, loaded once and shared (a failed one is tried again next time). */
export function loadImage(url) {
  if (!images.has(url)) {
    images.set(url, new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { images.delete(url); reject(new Error("border picture missing")); };
      img.src = url;
    }));
  }
  return images.get(url);
}

/**
 * Draw `frame` ({ kind: "drawn", style } or { kind: "image", file }) over a width x height canvas context. weight
 * thickens the lines and spread moves them further in (for small swatches, where fine lines a few pixels apart would
 * merge or vanish). No frame, or an unknown style: nothing.
 */
export async function drawFrame(c, frame, { width, height, weight = 1, spread = 1, base = "/assets/cards/" } = {}) {
  if (!frame) return;
  if (frame.kind === "image") {
    if (!frame.file) return;
    const img = await loadImage(base + frame.file);
    c.drawImage(img, 0, 0, width, height);
    return;
  }
  const s = width / 1080, g = s * spread;  // g: places and sizes; s * weight: line widths
  const box = (inset, line, radius, color) => {
    c.lineWidth = line * s * weight;
    c.strokeStyle = color;
    c.beginPath();
    c.roundRect(inset * g, inset * g, width - 2 * inset * g, height - 2 * inset * g, radius * g);
    c.stroke();
  };
  c.save();
  if (frame.style === "line") {
    box(34, 2.5, 18, `rgba(${NAVY}, 0.62)`);
  } else if (frame.style === "double") {
    box(30, 2.5, 20, `rgba(${NAVY}, 0.55)`);
    box(42, 1.25, 12, `rgba(${NAVY}, 0.5)`);
  } else if (frame.style === "gold") {
    // A warm gold that reads on cream and on the night-sky blue, with a hair line just inside.
    box(32, 4.5, 26, GOLD);
    box(43, 1.25, 17, GOLD_SOFT);
  } else if (frame.style === "corners") {
    // Four corner brackets and a small diamond at each corner point; nothing along the sides.
    const d = 34 * g, arm = 110 * g, gap = 15 * g, r = 6.5 * s;
    c.strokeStyle = c.fillStyle = `rgba(${NAVY}, 0.72)`;
    c.lineWidth = 3.5 * s * weight;
    c.lineCap = "round";
    for (const [x, y, dx, dy] of [[d, d, 1, 1], [width - d, d, -1, 1], [d, height - d, 1, -1], [width - d, height - d, -1, -1]]) {
      c.beginPath();
      c.moveTo(x + dx * gap, y); c.lineTo(x + dx * arm, y);
      c.moveTo(x, y + dy * gap); c.lineTo(x, y + dy * arm);
      c.stroke();
      c.beginPath();
      c.moveTo(x, y - r * weight); c.lineTo(x + r * weight, y); c.lineTo(x, y + r * weight); c.lineTo(x - r * weight, y); c.closePath();
      c.fill();
    }
  }
  c.restore();
}
