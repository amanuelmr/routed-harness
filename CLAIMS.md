# Claims

Each claim names the file that shows it. "Tested" means we ran it and kept the output; "by code"
means the code and a unit test show it, but no held-out run exercised it.

| # | Claim | Evidence | Status | Confidence |
|---|---|---|---|---|
| 1 | The policy is one separate file. An engine only returns advice (tier, effort, confidence); `decide()` applies the policy's rules and floors after it, so an engine cannot go below a floor. The rules engine reads the policy's thresholds as input | `policy/route-policy.yaml`, `plugin/src/core.ts` (`Engine.suggest`, `decide`) | by code, tested (unit) | High |
| 2 | Two engines share one interface, and neither calls an LLM | `core.ts` `ENGINES = {rules, score}`; `core.test.ts` "both engines use no LLM" | tested (unit) | High |
| 3 | Every switch is priced before it happens: prefix, cache warmth, prices with the write premium | `estimate` block on every `decision` record in `traces/`; `estimateSwitch` in `core.ts`; `core.test.ts` checks the brief's 60K example (ratio 5) | tested | High that estimates are logged; Medium on accuracy (median estimate/actual 0.94, see FAILURES F9) |
| 4 | Actual usage is logged per call and matched to the decision that routed it | `reported_usage` in each decision record in `traces/` (joined by `decision_id`: input / cacheRead / output, latency, `estimate_check`); the raw `usage` records are in `runs/Best/<task>/agent/route/decisions.jsonl` | tested | High |
| 5 | Two levels of routing: between calls, and for a sub-task given a written spec | `level: call` records in every Best trace; `level: subtask` in `evidence/subtask-delegate/` | tested (sub-task in a smoke run, not in held-out runs) | Medium: the sub-task level ran in one smoke run, never in a held-out run |
| 6 | A sub-task gets a rewritten context (the spec only); the main session's request is never rewritten | `runChild` in `index.ts`; `context.kind: written-spec` in the sub-task decision; `index.ts` registers no `context`, `context_with_system` or `before_provider_request` hook; no `request_patch` record in `traces/` | tested | Medium: one smoke run |
| 7 | Compaction is treated as a cache reset | `session_compact` handler and `compactedSinceLastCall` in `estimateSwitch` | by code (0 compactions happened) | Medium: code path only, no compaction happened |
| 8 | At least two session signals step up, and an explicit rule steps down | `step_up` (failed commands, failing tests after edit, same-file edits, turns without progress) and `step_down` (3 calm turns and the switch pays back within 5 calls) in the policy; `core.test.ts` | tested | High |
| 9 | Floors cannot be lowered, not even by a retry | `decide` floor rule; retry branch of `route()`; `core.test.ts` "floor cannot be lowered" | by code (no held-out task touches a floor path) | Medium: unit tests and one tuning smoke; no held-out task touched a floor |
| 10 | 413 / 429 / 503 are handled: the route rests, then the next route, then the other model | retry branch of `route()`; `retry-other-other-provider` decisions in the Mistral-era Best runs (`evidence/mistral-dropped-connections/`) and in `evidence/subtask-delegate/decisions.jsonl` | tested (dropped connections; a 429 on Gemini in a tuning run). No held-out Best call failed after the move to Step 5, so the final traces have no retry | Medium: dropped connections and one 429 exercised it; 413 and 503 were never seen |
| 11 | `/route` command, receipt, one-command off switch | `evidence/off-switch/`; `receipt.md` in each `runs/Best/<task>/agent/route/` | tested | High |
| 12 | Decisions are replayable | `node scripts/replay.ts traces/*.jsonl` re-runs `decide` on recorded inputs and state: 0 of 337 held-out Best decisions change under the recorded policy; under the `score` engine 57 of 337 would change, so the same traces test another policy | tested | High |
| 13 | A model change applies at the next call | `evidence/switch-next-call/` | tested | High |
| 14 | The plugin loads in a Harbor run | `plugin_loaded` record at the top of every Best trace in `traces/` | tested | High |
| 15 | Keys never enter the repo | `.gitignore` (`sandbox/keys.env`); history scanned for every key value before each push | tested | High |
| 16 | $0 actual spend; reference costs use list prices checked 11 Dec 2026 | POLICY.md price table; RESULTS.md header | by record | High |
| 17 | A and B differ by at least 3× in price on input and on output | Step 5 $1.00 / $2.70 vs Nemotron 3.5 Super $0.15 / $0.47 per 1M: 6.7× and 5.7× | by record | Medium: Step 5 is priced at `stepfun/step-5`; NVIDIA serves `step-5-preview` (KNOWN_GAPS 10) |
| 17a | A and B are called through two different providers | `config/models.json` and `policy/route-policy.yaml`: A on `nvidia/…`, B on `openrouter/…`; every `usage` record in `traces/` names its route | tested | High that the APIs differ; see KNOWN_GAPS 8 for the shared upstream |
| 18 | Routing kept runs alive when one endpoint failed | With Mistral Large 4 as the strong model, every pinned trial ended on dropped connections and no Best trial did (`evidence/mistral-dropped-connections/`) | tested (superseded runs) | Medium: one three-hour outage, superseded runs |
| 19 | The held-out task `sigma67__ytmusicapi-909` cannot be passed in this environment: its reference fix scores 0, because three graded tests depend on the live YouTube Music API | `evidence/oracle-heldout/` (Harbor oracle run, `report.json`) | tested (oracle, once) | High that it failed today; Medium that it always will (the live API may change back) |

## What we do not claim

- That Best is better than A or B at passing tasks. Five tasks, one run each: a one-task difference is noise.
- That the score engine is learned. Its weights are hand-set (KNOWN_GAPS 12).
- That the two providers are fully independent. A goes through NVIDIA and B through OpenRouter, but OpenRouter runs B's free model on NVIDIA's servers (KNOWN_GAPS 8).
