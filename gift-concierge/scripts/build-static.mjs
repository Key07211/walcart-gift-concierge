// npm run static [-- --repo=https://github.com/owner/name] [--out=<folder>]
// Builds the static showcase into .static/ (git-ignored): the pages from web/ as they are, plus static/static-api.js (a
// stand-in for the server, in the browser) and static/demo-data.js (what it answers from; made by npm run static:record).
// The result is plain files with relative addresses, so it can be served from any folder (GitHub Pages serves a project
// from /<repository>/). No server, no keys: the three stories play from the recorded data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const OUT = path.resolve(ROOT, arg("out") ?? ".static"), REPO = arg("repo");
const WEB = path.join(ROOT, "web"), DATA = path.join(ROOT, "static", "demo-data.js");
if (!fs.existsSync(DATA)) { console.error("static/demo-data.js is missing: run npm run static:record first."); process.exit(1); }
if (OUT === ROOT || !OUT.startsWith(ROOT + path.sep)) { console.error("The output folder must be inside the project."); process.exit(1); }

fs.rmSync(OUT, { recursive: true, force: true });
// The QR code of the online demo's address is left out: the static copy has its own address and no code to scan.
fs.cpSync(WEB, OUT, { recursive: true, filter: source => path.basename(source) !== "qr-demo.svg" });
fs.copyFileSync(path.join(ROOT, "static", "static-api.js"), path.join(OUT, "static-api.js"));

// Addresses that start at the site's root become relative, in the scripts and in the recorded data.
const relative = text => text.replace(/(["'`(])\/assets\//g, "$1assets/");
for (const name of fs.readdirSync(OUT).filter(n => n.endsWith(".js"))) {
  const file = path.join(OUT, name);
  fs.writeFileSync(file, relative(fs.readFileSync(file, "utf8")));
}
const data = fs.readFileSync(DATA, "utf8");
const day = data.match(/"recordedOn":"(\d{4}-\d{2}-\d{2})"/)?.[1];
if (!day) { console.error("static/demo-data.js has no recording day: record it again."); process.exit(1); }
fs.writeFileSync(path.join(OUT, "demo-data.js"), relative(data));
const when = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const swap = (text, from, to) => { if (!text.includes(from)) throw new Error(`web/index.html no longer has: ${from}`); return text.replace(from, to); };
let html = fs.readFileSync(path.join(OUT, "index.html"), "utf8");
html = swap(html, `href="/styles.css"`, `href="styles.css"`);
html = swap(html, `src="/assets/giftbox/box-open.png"`, `src="assets/giftbox/box-open.png"`);
html = swap(html, `<script type="module" src="/app.js"></script>`, `<script src="demo-data.js"></script>\n  <script src="static-api.js"></script>\n  <script type="module" src="app.js"></script>`);
html = swap(html, `<title>Walmart Gift Concierge</title>`, `<title>WalCART Gift Concierge (static showcase)</title>\n  <meta name="robots" content="noindex, nofollow">
  <style>
    .static-strip { position: relative; z-index: 5; background: #fff3c4; color: #2e2f32; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 6px 16px; text-align: center; border-bottom: 1px solid #e6d58a; }
    .static-strip a { color: #0053e2; margin-left: 8px; white-space: nowrap; }
    @media (max-width: 600px) { .static-strip { font-size: 12px; padding: 5px 10px; } }
  </style>`);
html = swap(html, `<body>`, `<body>\n  <div class="static-strip" role="note">Static copy of a student hackathon prototype, not an official Walmart product. Only the three stories play here; product data was recorded on ${when} and has changed since.${REPO ? `<a href="${REPO}">Source and write-up</a>` : ""}</div>`);
html = swap(html, `Prices and availability come from Walmart.com when you search; confirm them and the delivery date at checkout.`,
  `This is a static copy: prices and availability were recorded on ${when} and have changed since; check Walmart.com.`);
if (/(href|src)="\/[^/]/.test(html)) throw new Error("index.html still has an address that starts at the site's root.");
fs.writeFileSync(path.join(OUT, "index.html"), html);
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

// Nothing private belongs here: only pages, artwork and the recorded demo data.
const files = fs.readdirSync(OUT, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
const bad = files.filter(e => /^\.env|\.pem$|\.sqlite/i.test(e.name));
if (bad.length) { fs.rmSync(OUT, { recursive: true, force: true }); console.error("Refusing to build: " + bad.map(e => e.name).join(", ")); process.exit(1); }
const bytes = files.reduce((sum, e) => sum + fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size, 0);
console.log(`${path.relative(ROOT, OUT)}: ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB, product data recorded on ${when}${REPO ? "" : " (no --repo link in the strip)"}`);
