// Builds .deploy/: everything the container needs and nothing else (step 12). It is the folder given to
// `gcloud run deploy --source .deploy`. Usage: npm run stage   (or: node scripts/stage-deploy.mjs <outDir> [--list])
// In: server/, web/, research/, package.json, package-lock.json, Dockerfile, .dockerignore, the questionnaire, and the data
// the app reads while running (data/story-runs.json, data/snapshot.sqlite, the trend supplement CSV).
// Never: .env, any key file, data/concierge.sqlite (local accounts), data/upload/, test/, scripts/, node_modules/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(process.argv.slice(2).find(a => !a.startsWith("--")) ?? path.join(ROOT, ".deploy"));
if (OUT === ROOT || ROOT.startsWith(OUT + path.sep)) throw new Error("refusing to empty the project or a folder above it");

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const copy = (from, to = from) => fs.cpSync(path.join(ROOT, from), path.join(OUT, to), { recursive: true });
for (const dir of ["server", "web", "research"]) copy(dir);
for (const file of ["package.json", "package-lock.json", "Dockerfile"]) copy(file);
fs.copyFileSync(path.join(ROOT, "deploy.dockerignore"), path.join(OUT, ".dockerignore"));
fs.copyFileSync(path.join(ROOT, "..", "questionnaire_config.json"), path.join(OUT, "questionnaire_config.json"));

// The data read while running. data/team/ is used only by the scripts that build these files, so none of it goes.
const DATA = ["data/story-runs.json", "data/snapshot.sqlite", "data/product_trend_mapping_supplement.csv"];
const missing = [];
for (const file of DATA) {
  if (fs.existsSync(path.join(ROOT, file))) { fs.mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true }); copy(file); }
  else missing.push(file);
}

// The list, its size, and the check that nothing private came along.
const files = [];
const walk = dir => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push({ file: path.relative(OUT, full).split(path.sep).join("/"), size: fs.statSync(full).size });
  }
};
walk(OUT);
const FORBIDDEN = [/(^|\/)\.env(\.|$)/, /\.pem$/i, /\.key$/i, /(^|\/)concierge\.sqlite/, /^data\/upload\//, /(^|\/)node_modules\//, /^test\//, /^scripts\//];
const bad = files.filter(f => FORBIDDEN.some(re => re.test(f.file)));
const total = files.reduce((sum, f) => sum + f.size, 0);
const mb = n => `${(n / 1024 / 1024).toFixed(2)} MB`;
const byTop = {};
for (const f of files) { const top = f.file.includes("/") ? f.file.split("/")[0] + "/" : f.file; byTop[top] = (byTop[top] ?? { n: 0, size: 0 }); byTop[top].n++; byTop[top].size += f.size; }
console.log(`Staged ${files.length} files, ${mb(total)}, in ${OUT}`);
for (const [top, { n, size }] of Object.entries(byTop).sort((a, b) => b[1].size - a[1].size)) console.log(`  ${top.padEnd(32)} ${String(n).padStart(4)} files  ${mb(size).padStart(10)}`);
if (process.argv.includes("--list")) for (const f of files) console.log(`    ${f.file}  ${f.size}`);
if (missing.length) console.warn(`Missing (the app still starts, with less): ${missing.join(", ")}`);
if (bad.length) { console.error(`Refusing: private files in the staged folder: ${bad.map(f => f.file).join(", ")}`); process.exit(1); }
