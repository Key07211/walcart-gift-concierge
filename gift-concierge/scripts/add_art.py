"""Add new artwork to the app: greeting card pictures, card borders, sticker sets and recipient card designs.

Put the files in art-inbox/ (created on the first run), then run from the gift-concierge folder:

    python scripts/add_art.py            add everything in the inbox
    python scripts/add_art.py --dry-run  only say what would happen
    python scripts/add_art.py --force    also add pictures that fail a check (see the warnings)

Where a file goes decides what it becomes. Names use small letters, digits and hyphens.

    art-inbox/cards/<occasion>/<name>.png      a card for one occasion (birthday, christmas, valentines, mothers-day,
                                               fathers-day, anniversary, wedding, graduation, thank-you, just-because)
    art-inbox/cards/general/<group>/<name>.png a card for any occasion, shown under <group> (for example animals, art)
    art-inbox/frames/<name>.png                a border: transparent PNG, 3:4, with a clear middle. A thin one
                                               (decoration in the outer 6%) is laid over the card; a thick one (a
                                               picture frame, a garland) holds the whole card, smaller, in its middle
    art-inbox/stickers/<name>.png              a sticker set: transparent PNG, 3:4, stickers in the top-left corner
                                               and in the bottom-right corner (the second is shown small)
    art-inbox/recipient/<group>/<name>.png     a recipient card design, shown under <group> (for example cute)

What the script does: brings each picture to the app's size, measures what the app needs (where the words may
start on a greeting card; the clear middle of a thick border; light or dark lettering on a recipient card),
places the stickers where they never touch the words, writes the web copy into
web/assets/cards/ and adds it to the right list there. A file with a key that already exists replaces it.
Finished originals move to art-inbox/done/. The running app reads the lists on every request: refresh the
page to see new art. The online copy changes only with the next deploy.

Needs Python with Pillow and numpy.
"""
import json
import re
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
INBOX = ROOT / "art-inbox"
CARDS = ROOT / "web" / "assets" / "cards"
OCCASIONS = ["birthday", "christmas", "valentines", "mothers-day", "fathers-day", "anniversary", "wedding", "graduation", "thank-you", "just-because"]
PICTURES = {".png", ".jpg", ".jpeg", ".webp"}
NAME = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
CARD_SIZE, RECIPIENT_SIZE = (1080, 1440), (1400, 921)
GAP, FLOOR, CEILING = 0.025, 0.62, 0.72   # the words start between 62% and 72% of a card's height

DRY, FORCE = "--dry-run" in sys.argv, "--force" in sys.argv
added, skipped = [], []


def title(name):
    return name.replace("-", " ").capitalize()


def one_line(entry):
    return "{ " + ", ".join(f"{json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}" for k, v in entry.items()) + " }"


def read_list(path, field):
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"_note": "", field: []}
    data.setdefault(field, [])
    return data


def write_list(path, data, field, compact=True):
    if DRY:
        return
    if compact:
        body = ",\n".join("    " + one_line(e) for e in data[field])
        text = "{\n  \"_note\": " + json.dumps(data.get("_note", ""), ensure_ascii=False) + ",\n  " + json.dumps(field) + ": [\n" + body + "\n  ]\n}\n"
    else:
        text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    json.loads(text)
    path.write_text(text, encoding="utf-8")


def put(entries, entry):
    """Replace the entry with the same key, or add it at the end."""
    for i, old in enumerate(entries):
        if old.get("key") == entry["key"]:
            entries[i] = {**old, **entry}
            return "replaced"
    entries.append(entry)
    return "added"


def fit(im, size):
    """Cut evenly to the target shape, then resize."""
    w, h = im.size
    ratio = size[0] / size[1]
    if w / h > ratio:
        new_w = round(h * ratio)
        im = im.crop(((w - new_w) // 2, 0, (w - new_w) // 2 + new_w, h))
    else:
        new_h = round(w / ratio)
        im = im.crop((0, (h - new_h) // 2, w, (h - new_h) // 2 + new_h))
    return im.resize(size, Image.LANCZOS)


def picture_end(im):
    """The height (0..1) below which a card is clear paper, in the middle 84% of the width."""
    a = np.asarray(im.convert("RGB").resize((540, 720))).astype(int)
    h, w, _ = a.shape
    paper = np.median(a[int(h * 0.95):].reshape(-1, 3), axis=0)
    rows = (np.abs(a - paper).sum(axis=2) > 60)[:, int(w * 0.08):int(w * 0.92)].mean(axis=1)
    noise = np.median(rows[int(h * 0.9):])
    end = h
    for y in range(int(h * 0.88), 0, -1):
        if rows[y] > noise + 0.02:
            break
        end = y
    return end / h


def web_copy(im, file):
    """A see-through picture for the web: WebP, about a tenth of the PNG's size, edges kept exact."""
    im.save(CARDS / file, "WEBP", quality=90, method=6)


def done(src):
    if DRY:
        return
    target = INBOX / "done" / src.relative_to(INBOX)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(target))


def skip(src, why):
    skipped.append(f"{src.relative_to(INBOX)}: {why}")


def files(folder):
    return sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in PICTURES) if folder.exists() else []


def names_ok(src, *parts):
    bad = [p for p in parts if not NAME.match(p)]
    if bad:
        skip(src, f"use small letters, digits and hyphens in names (found {', '.join(repr(b) for b in bad)})")
    return not bad


# Greeting cards.
card_list = read_list(CARDS / "greeting-cards.json", "cards")
for src in files(INBOX / "cards"):
    rel = src.relative_to(INBOX / "cards").with_suffix("").parts
    if len(rel) == 2 and rel[0] in OCCASIONS:
        if not names_ok(src, rel[1]):
            continue
        key = f"{rel[0]}-{rel[1]}"
        entry = {"key": key, "label": f"{title(rel[0])}, {rel[1].replace('-', ' ')}", "kind": "occasion", "occasion": rel[0], "file": f"{key}.jpg"}
    elif len(rel) in (2, 3) and rel[0] == "general":
        group, name = (rel[1], rel[2]) if len(rel) == 3 else ("more", rel[1])
        if not names_ok(src, group, name):
            continue
        key = f"general-{group}-{name}"
        entry = {"key": key, "label": title(name), "kind": "general", "group": title(group), "file": f"{key}.jpg"}
    else:
        skip(src, "put it in cards/<occasion>/ or cards/general/<group>/ (occasions: " + ", ".join(OCCASIONS) + ")")
        continue
    im = fit(Image.open(src).convert("RGB"), CARD_SIZE)
    end = picture_end(im)
    top = max(FLOOR, end + GAP)
    if top > CEILING and not FORCE:
        skip(src, f"the picture reaches {end:.0%} of the height, so the words would not fit. Leave the lower third blank, or run with --force")
        continue
    entry["textTop"] = round(min(top, CEILING), 3)
    if not DRY:
        im.save(CARDS / entry["file"], quality=85, optimize=True, progressive=True)
    added.append(f"card    {key}: picture ends at {end:.0%}, words start at {entry['textTop']:.0%} ({put(card_list['cards'], entry)})")
    done(src)
if any(a.startswith("card") for a in added):
    write_list(CARDS / "greeting-cards.json", card_list, "cards")

# Borders. A thin one (decoration in the outer 6%) is laid over the card as it is. A thick one (a picture frame, a
# garland) gets an "opening": the app shows the whole card, made smaller, inside it.
def frame_opening(im):
    """The clear middle of a frame, as fractions [left, top, right, bottom]: where the frame's inner edge runs."""
    solid = np.asarray(im)[:, :, 3] > 128
    h, w = solid.shape
    cx, cy = w // 2, h // 2

    def reach(lines, centre, size):
        near = np.array([centre - np.argmax(r[:centre][::-1]) if r[:centre].any() else 0 for r in lines])
        far = np.array([centre + np.argmax(r[centre:]) if r[centre:].any() else size for r in lines])
        return float(np.percentile(near, 25)) / size, float(np.percentile(far, 75)) / size

    left, right = reach(solid[int(h * 0.3):int(h * 0.7)], cx, w)
    top, bottom = reach(solid[:, int(w * 0.3):int(w * 0.7)].T, cy, h)
    return [left, top, right, bottom]


frame_list = read_list(CARDS / "frames.json", "frames")
for src in files(INBOX / "frames"):
    name = src.stem
    if src.suffix.lower() != ".png":
        skip(src, "a border must be a PNG with a transparent middle")
        continue
    if not names_ok(src, name):
        continue
    original = Image.open(src).convert("RGBA")
    if abs(original.width / original.height - 0.75) > 0.01:
        skip(src, f"a border must be 3:4 (for example 1080x1440); this one is {original.width}x{original.height}")
        continue
    im = original.resize(CARD_SIZE, Image.LANCZOS)
    alpha = np.asarray(im)[:, :, 3] > 24
    h, w = alpha.shape
    middle = alpha[int(h * 0.06):int(h * 0.945), int(w * 0.06):int(w * 0.94)].copy()
    ch, cw = int(h * 0.06), int(w * 0.06)   # corners may reach 12% in from each edge
    for ys in (slice(0, ch), slice(-ch, None)):
        for xs in (slice(0, cw), slice(-cw, None)):
            middle[ys, xs] = False
    entry = {"key": name, "label": title(name), "kind": "image", "file": f"frame-{name}.webp", "thumb": f"frame-{name}-thumb.webp"}
    note = "laid over the card"
    if middle.mean() > 0.005:
        # A thick border. Empty margins around it are cut away first, so the frame reaches the card's edges.
        ys, xs = np.where(np.asarray(original)[:, :, 3] > 24)
        box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
        if (box[2] - box[0]) / original.width > 0.9 and (box[3] - box[1]) / original.height > 0.9:
            im = original.crop(box).resize(CARD_SIZE, Image.LANCZOS)
        left, top, right, bottom = frame_opening(im)
        if (right - left < 0.55 or bottom - top < 0.55) and not FORCE:
            skip(src, f"the clear middle is only {right - left:.0%} x {bottom - top:.0%} of the picture; a card would be too small in it. Leave at least 55% each way, or run with --force")
            continue
        # The card goes a little under the frame's inner edge, so no gap shows.
        entry["opening"] = [round(max(0, left - 0.004), 3), round(max(0, top - 0.004), 3), round(min(1, right + 0.004), 3), round(min(1, bottom + 0.004), 3)]
        ow, oh = entry["opening"][2] - entry["opening"][0], entry["opening"][3] - entry["opening"][1]
        note = f"the card shows at {max(ow, oh):.0%} inside it (opening {ow:.0%} x {oh:.0%})"
    if not DRY:
        web_copy(im, entry["file"])
        web_copy(im.resize((240, 320), Image.LANCZOS), entry["thumb"])
    how = put(frame_list["frames"], entry)
    if "opening" not in entry:
        for old in frame_list["frames"]:
            if old.get("key") == name:
                old.pop("opening", None)
    added.append(f"border  {name}: {note} ({how})")
    done(src)
if any(a.startswith("border") for a in added):
    write_list(CARDS / "frames.json", frame_list, "frames")

# Sticker sets: one transparent picture with stickers in the top-left corner and in the bottom-right corner. The
# top-left group goes over the card's picture; the bottom-right group is made small enough for the free corner beside
# the mark, clear of the words and the From line. The web copy is a whole-card overlay with both groups in place.
TOP_LEFT = {"x": 0.055, "y": 0.03, "scale": 0.8, "max_w": 0.36, "max_h": 0.30}   # of the card
BOTTOM_RIGHT = (0.76, 0.862, 0.945, 0.985)                                         # the free corner: left, top, right, bottom
sticker_list = read_list(CARDS / "stickers.json", "stickers")
for src in files(INBOX / "stickers"):
    name = src.stem
    if src.suffix.lower() != ".png":
        skip(src, "a sticker set must be a PNG with a transparent background")
        continue
    if not names_ok(src, name):
        continue
    original = Image.open(src).convert("RGBA")
    if abs(original.width / original.height - 0.75) > 0.01:
        skip(src, f"a sticker set must be 3:4 (for example 1080x1440); this one is {original.width}x{original.height}")
        continue
    a = np.asarray(original)
    solid = a[:, :, 3] > 24
    h, w = solid.shape
    yy, xx = np.mgrid[0:h, 0:w]
    side = yy / h + xx / w          # below 1: the top-left half; above 1: the bottom-right half
    if (solid & (np.abs(side - 1) < 0.12)).mean() > 0.0005 and not FORCE:
        skip(src, "something sits across the middle of the picture. Keep the stickers in the top-left and bottom-right corners, or run with --force")
        continue
    W, H = CARD_SIZE
    overlay = Image.new("RGBA", CARD_SIZE, (0, 0, 0, 0))
    entry = {"key": name, "label": title(name), "file": f"sticker-{name}.webp", "thumb": f"sticker-{name}-thumb.webp"}
    parts = []
    for where, mask in (("top-left", solid & (side < 1)), ("bottom-right", solid & (side >= 1))):
        if not mask.any():
            continue
        ys, xs = np.where(mask)
        box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
        group = Image.fromarray(np.where(mask[:, :, None], a, 0).astype(np.uint8), "RGBA").crop(box)
        natural = W / w             # the group's size if the whole picture were laid on the card
        if where == "top-left":
            s = min(natural * TOP_LEFT["scale"], TOP_LEFT["max_w"] * W / group.width, TOP_LEFT["max_h"] * H / group.height)
            size = (max(1, round(group.width * s)), max(1, round(group.height * s)))
            at = (round(TOP_LEFT["x"] * W), round(TOP_LEFT["y"] * H))
        else:
            bl, bt, br, bb = BOTTOM_RIGHT
            s = min(natural, (br - bl) * W / group.width, (bb - bt) * H / group.height)
            size = (max(1, round(group.width * s)), max(1, round(group.height * s)))
            at = (round(br * W) - size[0], round(bb * H) - size[1])
            # The From line is centred; it may be this wide (of the card) before it would reach the stickers.
            entry["fromWidth"] = round(min(0.84, 2 * (at[0] / W - 0.5 - 0.02)), 3)
        overlay.alpha_composite(group.resize(size, Image.LANCZOS), at)
        parts.append(f"{where} {size[0] / W:.0%} wide")
    if not parts:
        skip(src, "the picture is empty")
        continue
    ys, xs = np.where(solid)
    thumb = original.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    thumb.thumbnail((228, 304), Image.LANCZOS)
    small = Image.new("RGBA", (240, 320), (0, 0, 0, 0))
    small.alpha_composite(thumb, ((240 - thumb.width) // 2, (320 - thumb.height) // 2))
    if not DRY:
        web_copy(overlay, entry["file"])
        web_copy(small, entry["thumb"])
    added.append(f"sticker {name}: {', '.join(parts)} ({put(sticker_list['stickers'], entry)})")
    done(src)
if any(a.startswith("sticker") for a in added):
    if not sticker_list.get("_note"):
        sticker_list["_note"] = "Sticker sets for the greeting card. {file} is a transparent 1080x1440 picture in this folder, laid over the whole card above its picture and border and under the words; {thumb} is the small picture for the picker. With a set on, the From line may be {fromWidth} of the card wide (it sits beside the bottom-right stickers). Added by scripts/add_art.py."
    write_list(CARDS / "stickers.json", sticker_list, "stickers")

# Recipient card designs.
style_list = read_list(CARDS / "recipient-styles.json", "styles")
for src in files(INBOX / "recipient"):
    rel = src.relative_to(INBOX / "recipient").with_suffix("").parts
    group, name = (rel[0], rel[1]) if len(rel) == 2 else ("more", rel[0]) if len(rel) == 1 else (None, None)
    if group is None:
        skip(src, "put it in recipient/<group>/")
        continue
    if not names_ok(src, group, name):
        continue
    key = f"{group}-{name}"
    im = fit(Image.open(src).convert("RGB"), RECIPIENT_SIZE)
    # The name and the line under it are printed in the lower left; lettering is dark only when the field is clearly
    # light under both of them (a light picture with a dark strip along the bottom gets light lettering).
    grey = im.convert("L")
    fields = [grey.crop(box) for box in ((0, 368, 770, 921), (98, 640, 770, 760), (98, 760, 600, 830))]
    ink = "dark" if min(np.asarray(f).mean() for f in fields) > 165 else "light"
    if not DRY:
        im.save(CARDS / f"recipient-{key}.jpg", quality=85, optimize=True, progressive=True)
    added.append(f"design  {key}: {ink} lettering ({put(style_list['styles'], {'key': key, 'label': title(name), 'group': title(group), 'ink': ink})})")
    done(src)
if any(a.startswith("design") for a in added):
    write_list(CARDS / "recipient-styles.json", style_list, "styles", compact=False)

for folder in [INBOX / "cards" / "general", INBOX / "frames", INBOX / "stickers", INBOX / "recipient", *(INBOX / "cards" / o for o in OCCASIONS)]:
    folder.mkdir(parents=True, exist_ok=True)

print(("Dry run. " if DRY else "") + f"{len(added)} added, {len(skipped)} left in the inbox.")
for line in added:
    print("  + " + line)
for line in skipped:
    print("  ! " + line)
if not added and not skipped:
    print(f"The inbox is empty. Put pictures in {INBOX} (see the top of this file for the folders).")
elif added and not DRY:
    print("Refresh the page to see them. Labels can be edited in web/assets/cards/*.json. Online changes with the next deploy.")
