// Replay past routing decisions under the current (or another) policy and engine.
//   node scripts/replay.ts [--policy policy/route-policy.yaml] [--engine rules] traces/*.jsonl
// For each recorded call decision it re-runs engine + policy on the recorded inputs and state,
// and prints every decision that would change. Exit code 0 always; this is a report.
import * as fs from "node:fs";
import YAML from "../plugin/node_modules/yaml/dist/index.js";
import { ENGINES, decide, type Policy } from "../plugin/src/core.ts";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const policyPath = opt("--policy", "policy/route-policy.yaml");
const engineName = opt("--engine", "");
const policy = YAML.parse(fs.readFileSync(policyPath, "utf8")) as Policy;
let total = 0, changed = 0;
for (const file of args) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.type !== "decision" || r.level !== "call" || !r.state || !r.engine) continue;
    total++;
    const engine = ENGINES[engineName || r.engine.name];
    const advice = engine.suggest(r.engine.inputs, r.state, policy);
    const d = decide(policy, r.state, r.engine.inputs, advice, r.request_reason);
    if (d.tier !== r.to.tier || d.effort !== r.to.effort || d.rule !== r.policy.rule) {
      changed++;
      console.log(`${file} ${r.decision_id}: was ${r.to.tier}/${r.to.effort} (${r.policy.rule}) -> now ${d.tier}/${d.effort} (${d.rule})`);
    }
  }
}
console.log(`${changed} of ${total} call decisions change under ${policyPath} (policy ${policy.version}, engine ${engineName || "as recorded"}).`);
