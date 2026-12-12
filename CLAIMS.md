# Claims

Each claim names the file that shows it. "Tested" means we ran it and kept the output; "by code"
means the code and a unit test show it, but no held-out run exercised it.

| # | Claim | Evidence | Status |
|---|---|---|---|
| 1 | The policy is a separate file; engines never read it except through `decide()` | `policy/route-policy.yaml`, `plugin/src/core.ts` (`decide`, `Engine`) | by code |
| 2 | Two engines share one interface, and neither calls an LLM | `core.ts` `ENGINES = {rules, score}`; `core.test.ts` "both engines use no LLM" | tested (unit) |
| 3 | Every switch is priced before it happens: prefix, cache warmth, prices with the write premium | `estimate` block on every `decision` record in `traces/`; `estimateSwitch` in `core.ts`; `core.test.ts` checks the brief's 60K example (ratio 5) | tested |
| 4 | Actual usage is logged per call and matched to the decision that routed it | `usage` records (`decision_id`, input / cacheRead / output, latency, `estimate_check`) in `traces/` | tested |
| 5 | Two levels of routing: between calls, and for a sub-task given a written spec | `level: call` records in every Best trace; `level: subtask` in `evidence/subtask-delegate/` | tested (sub-task in a smoke run, not in held-out runs) |
| 6 | A sub-task gets a rewritten context (the spec only); the main session's history is never rewritten | `runChild` in `index.ts`; `context.kind: written-spec` in the sub-task decision | tested |
| 7 | Compaction is treated as a cache reset | `session_compact` handler and `compactedSinceLastCall` in `estimateSwitch` | by code (0 compactions happened) |
| 8 | At least two session signals step up, and an explicit rule steps down | `step_up` (failed commands, failing tests after edit, same-file edits, turns without progress) and `step_down` (3 calm turns and the switch pays back within 5 calls) in the policy; `core.test.ts` | tested |
| 9 | Floors cannot be lowered, not even by a retry | `decide` floor rule; retry branch of `route()`; `core.test.ts` "floor cannot be lowered" | by code (no held-out task touches a floor path) |
| 10 | 413 / 429 / 503 are handled: the route rests, then the next route, then the other model | retry branch of `route()`; `retry-other-other-provider` decisions in the Mistral-era Best runs (`evidence/mistral-dropped-connections/`) and in `evidence/subtask-delegate/decisions.jsonl` | tested (dropped connections; a 429 on Gemini in a tuning run). No held-out Best call failed after the move to Step 5, so the final traces have no retry |
| 11 | `/route` command, receipt, one-command off switch | `evidence/off-switch/`; `receipt.md` in each `runs/Best/<task>/agent/route/` | tested |
| 12 | Decisions are replayable | `node scripts/replay.ts traces/*.jsonl` re-runs `decide` on recorded inputs and state: 0 of 222 held-out Best decisions change under the recorded policy; under the `score` engine 53 of 222 would change, so the same traces test another policy | tested |
| 13 | A model change applies at the next call | `evidence/switch-next-call/` | tested |
| 14 | The plugin loads in a Harbor run | `plugin_loaded` record at the top of every Best trace in `traces/` | tested |
| 15 | Keys never enter the repo | `.gitignore` (`sandbox/keys.env`); history scanned for every key value before each push | tested |
| 16 | $0 actual spend; reference costs use list prices checked 11 Dec 2026 | POLICY.md price table; RESULTS.md header | by record |
| 17 | A and B differ by at least 3× in price on input and on output | Step 5 $1.00 / $2.70 vs Nemotron 3.5 Super $0.15 / $0.47 per 1M: 6.7× and 5.7× | by record |
| 17a | A and B are called through two different providers | `config/models.json` and `policy/route-policy.yaml`: A on `nvidia/…`, B on `openrouter/…`; every `usage` record in `traces/` names its route | tested |
| 18 | Routing kept runs alive when one endpoint failed | With Mistral Large 4 as the strong model, every pinned trial ended on dropped connections and no Best trial did (`evidence/mistral-dropped-connections/`) | tested (superseded runs) |

## What we do not claim

- That Best is better than A or B at passing tasks. Five tasks, one run each: a one-task difference is noise.
- That the score engine is learned. Its weights are hand-set (KNOWN_GAPS 12).
- That the two providers are fully independent. A goes through NVIDIA and B through OpenRouter, but OpenRouter runs B's free model on NVIDIA's servers (KNOWN_GAPS 8).
