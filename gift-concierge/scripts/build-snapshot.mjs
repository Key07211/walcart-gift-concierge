// Builds the local Walmart snapshot (data/snapshot.sqlite) on its own. This is step 2 of scripts/build-demo-data.mjs,
// where the work is done (scripts/data/snapshot.mjs): the team's catalog looked up again, one search per questionnaire
// interest, extra searches for each example, and every product the examples use.
//
//   node scripts/build-snapshot.mjs            (from the gift-concierge folder)
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const run = spawnSync(process.execPath, [path.join(here, "build-demo-data.mjs"), "--step", "snapshot"], { stdio: "inherit" });
process.exit(run.status ?? 1);
