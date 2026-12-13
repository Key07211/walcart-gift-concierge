// Prints how long the latest live runs took (step 22), from the numbers kept in gift_sessions.usage_json.timing.
// Read-only: opens the database for reading and changes nothing. Usage: node scripts/print-timing.mjs [N] [dbFile]
import { DatabaseSync } from "node:sqlite";
import { config } from "../server/config.mjs";

const limit = Number(process.argv[2]) || 10;
const db = new DatabaseSync(process.argv[3] || config.dbFile, { readOnly: true });
const runs = [];
for (const row of db.prepare("SELECT id, usage_json FROM gift_sessions WHERE usage_json LIKE '%\"timing\"%' ORDER BY id DESC LIMIT 200").all()) {
  const usage = JSON.parse(row.usage_json);
  for (const t of usage.timing ?? []) runs.push({ session: row.id, cost: usage.costUsd ?? null, ...t });
}
runs.sort((a, b) => String(b.at).localeCompare(String(a.at)));
const s = ms => (ms == null ? "   -  " : `${(ms / 1000).toFixed(1).padStart(5)}s`);
console.log("session  kind   when (UTC)            pre-search  first pick  total   model turns (seconds, output tokens, tools)");
for (const r of runs.slice(0, limit)) {
  const turns = (r.turns ?? []).map(t => `${(t.ms / 1000).toFixed(1)}s/${t.outputTokens ?? "?"}t${t.tools?.length ? ` ${[...new Set(t.tools)].join("+")}` : ""}${t.toolMs != null ? ` (+${(t.toolMs / 1000).toFixed(1)}s tools)` : ""}`);
  console.log(`${String(r.session).padStart(7)}  ${String(r.kind).padEnd(5)}  ${String(r.at).slice(0, 19).padEnd(20)}  ${s(r.preSearchMs)}      ${s(r.firstPartialMs)}     ${s(r.totalMs)}  ${turns.length}: ${turns.join(" | ")}`);
}
const firsts = runs.slice(0, limit).filter(r => r.kind === "first" && r.totalMs != null).map(r => r.totalMs).sort((a, b) => a - b);
if (firsts.length) console.log(`\nfirst runs: ${firsts.length}, total median ${s(firsts[Math.floor((firsts.length - 1) / 2)])}`);
