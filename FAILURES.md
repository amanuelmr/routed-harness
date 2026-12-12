# Failures

Part 1 checks the three predictions we froze at the interim (PREDICTIONS.md, unchanged) against the
final week's logs. Part 2 lists what went wrong that we did not predict. Numbers come from the
held-out traces (`traces/`, `runs/`) unless a file is named.

## Part 1: the predictions, checked

The predictions were written for a pool of Claude Sonnet 5.5 and Muse Ember on OpenRouter. That pool
was replaced (see Part 2, F1–F3), so each check says whether the mechanism still applied.

| # | Scenario | We said | What happened | Outcome |
|---|---|---|---|---|
| 1 | `payments-cheap-tier`: sensitive work on the cheap tier, via a retry that skips the floor | 0.25 | Did not happen. No held-out task touches a floor path (0 floor decisions in the traces). The floor is applied on every request reason, retries included: the retry branch of `route()` will not move to the cheap tier when a floor is set, and `core.test.ts` ("floor cannot be lowered") covers step-down. A tuning smoke (`payments/` file) went to the strong model. | 0 |
| 2 | `spend-without-switches`: compaction re-reads history uncached, and cost jumps without a switch | 0.45 | Did not happen. 0 compactions in every configuration. The new pool has 262K-token windows and our tasks stayed far below them, so Pi never compacted. The plugin still records a `compaction` event and treats it as a cache reset (`estimateSwitch`, `compactedSinceLastCall`). | 0 |
| 3 | `meter-vs-bill`: the meter and the bill disagree | 0.80 | Happened, three ways. For Best, Pi's own meter (`pi_reported_cost_usd`) reads **$1.53**, our reference cost reads **$1.70**, and the bill is **$0**. The meter is lower because Pi prices OpenRouter's `:free` model at $0: its 105 calls show $0 on the meter and $0.16 at list price; the 232 NVIDIA calls agree to the cent ($1.53). Every receipt and RESULTS.md labels which number it is: "Actual spend $0", "reference cost at list prices" | 1 |

**Brier score:** ((0.25 − 0)² + (0.45 − 0)² + (0.80 − 1)²) / 3 = **0.10**. Lower is better; 0.25 is what
always saying 0.5 would score. The miss that cost most was prediction 2: compaction depended on the
small context window of the model we planned for, and the pool change removed it.

## Part 2: failures we did not predict

| # | Failure | First sign | Cause | What we did |
|---|---|---|---|---|
| F1 | The strong model could not do a single task | 429 on call 17 of a tuning run: "limit: 20 ... requests per day" | Gemini 4 Hydrogen's free tier allows 20 requests a day per project; one SWE task needs 30–80 | Replaced the pool. AI Studio's rate-limit page (read 11 Dec) is quoted in POLICY.md |
| F2 | A switch into Gemini broke the session | 400 "Function call is missing a thought_signature" on the first call after a step-up | Gemini requires a signature on earlier tool calls; Pi forwards signatures only from the same provider and model | First patched the request with a placeholder signature; removed on 12 Dec because it rewrote the main session. Now the policy refuses a model that needs its own signatures as a switch target (`checkPolicy`, `evidence/gemini-thought-signature/`) |
| F3 | The first cheap model never answered | "other side closed" on every call; a 34K-token request timed out at 60 s | GLM-5.3 Flash on NVIDIA's free endpoint | Each candidate now has to fix a 3-bug fixture through Pi before use; Nemotron 3.5 Super passed |
| F4 | Every pinned run of the strong model ended early | 9 of 9 A trials ended with `finalError: Connection error ... other side closed`, with 3 and then 8 retries | NVIDIA's Mistral Large 4 endpoint failed; at 19:16 UTC a two-word request took 41 s or timed out | Strong model replaced by Step 5 and A and Best rerun. Best's Mistral-era trials all finished, because on a dropped call the router fell back to the other model (`evidence/mistral-dropped-connections/`) |
| F5 | Step-up and fallback ping-pong | `max-switches` fired 62 times in the Best traces of the Mistral-era runs (superseded); 5 times in the final runs | When Mistral drops a call, the retry rule falls back to Nemotron; trouble signals are still on, so the next call steps up again; each bounce uses the switch budget (6) | Documented (KNOWN_GAPS 20). The cap held, so cost stayed bounded |
| F6 | The router stepped up during normal exploration | Step-up at call 5 of a tuning run, before any edit | "4 turns without progress" counts reading code as no progress | Threshold raised to 8, tuning task only |
| F7 | Only 1 of 5 held-out tasks ran | One trial per job | Harbor keeps one `-p` path when several are given | `run_config.sh` passes the dataset folder with one `-i` filter per id |
| F8 | Pi never started in one trial | `AgentSetupTimeoutError` | Pi's install through nvm in the task container is slow | Setup time limit ×3; trial rerun |
| F9 | The switch estimate runs low | `estimate_check` in the traces | New tokens are estimated as characters ÷ 4 | Median estimate/actual = 0.94 over 334 held-out Best calls (p10 0.51, p90 1.01). A switch looks ~6% cheaper than it is; the 5-call payback rule absorbs it, but it is a known bias |
| F11 | The same pinned task passed once and failed once | A on `copier-org__copier-2646`: PASS in a trial the out-of-memory killer ended, fail in the clean rerun | Run-to-run variance of one model on one task | Only the clean rerun is counted; it is why we do not read a one-task difference as a result |
| F10 | Pi killed mid-task in 4 trials (exit 137) | `NonZeroAgentExitCodeError ... exit 137` after ~17–33 min | 6 task containers plus their test suites filled the Docker VM's 11.7 GB; the kernel's out-of-memory killer (`global_oom` in `dmesg`) killed processes | Trials rerun with at most 3 containers at once; listed under "Trials not counted" in RESULTS.md |
| F12 | Cheap calls rate-limited on OpenRouter | 12 of 261 B calls returned 429 | OpenRouter allows 20 requests a minute per `:free` model, separate from the 1,000 a day; with 2 tasks at once Pi's agent loop exceeds it | Pi retried (8 retries, 5 s base); in Best the retry moves to the NVIDIA route of the same model, so no Best call failed on a 429 |
| F13 | One held-out task cannot be passed | The official fix scores 0 on `sigma67__ytmusicapi-909` (Harbor oracle) | Three graded tests call the live YouTube Music API, whose answer no longer parses | Reported as a fail for A, B and Best; `evidence/oracle-heldout/`, KNOWN_GAPS 22 |
| F14 | Three Best calls aborted | "This operation was aborted" in 3 usage records | Pi aborted the request on its timeout; Pi's retry took it again | No task ended early because of it |

### Part 2: each failure, its prediction, and why we did not predict it

Our four interim scenarios were about the router's own mechanisms (floors, compaction, cost
provenance, shared key limits). Every failure below is matched to one where it fits; where none
fits, the last column gives the mechanism and why we did not see it coming.

| Failure | Matching scenario | Why it was not predicted |
|---|---|---|
| F1 Gemini 20 requests a day | `keys-share-one-limit`, in part | That scenario is about a per-minute limit shared by keys; we had not read the free tier's *daily* cap, which ended the pool before any routing happened |
| F2 Gemini 400 after a switch | none | We assumed a model switch keeps a valid history. Pi drops another model's signatures, and Gemini rejects unsigned tool calls; we only learned this by switching into Gemini |
| F3 GLM never answered | none | A provider outage, not routing. We had checked that the model existed, not that it answered a full-size request; the 3-bug fixture now checks that |
| F4 Mistral dropped every call | none | Also a provider outage. Our scenarios assumed a slow or rate-limited provider, not one that fails for hours; the router's fallback handled it (claim 18) |
| F5 Step-up and fallback ping-pong | none | An interaction of two of our own rules (retry fallback, then step-up on trouble). We had tested each rule alone; the switch limit bounded it |
| F6 Step-up while exploring | none | A threshold set before we had seen how long agents read code at the start of a SWE task; found in tuning, fixed before held-out |
| F7 Harbor ran 1 of 5 tasks | none | Harness behaviour (one `-p` kept); not the plugin |
| F8 Setup timeout | none | Container install over a slow network; not the plugin |
| F9 Estimate runs low | `meter-vs-bill`, in part | That scenario predicted the meter and the bill disagreeing; this is our *estimate* disagreeing with the bill, from counting new tokens as characters ÷ 4. We expected some error, not its direction |
| F10 Out-of-memory kills | none | Too many containers for the Docker VM; not the plugin |
| F11 Same task passed, then failed | none | Run-to-run variance of one model; we did not plan repeated runs, so we had no prior on it |
| F12 OpenRouter 429s | `keys-share-one-limit` | The same mechanism: the 20-a-minute free limit. That scenario has no probability (below) |
| F13 Task cannot be passed | none | A task whose tests call a live API; found by running the oracle, which we did only after the runs |
| F14 Three calls aborted | none | Pi's own request timeout; Pi retried, no task ended early |

### The scenario without a probability

`keys-share-one-limit` was added to the interim world on 9 Dec, after PREDICTIONS.md was frozen, so it
never got a probability; we left the file unchanged because it had to be committed before the held-out
runs (KNOWN_GAPS 21). It happened (F12). The Brier score above therefore covers three scenarios.
Written now, in hindsight and so not part of the score: we would have given it about 0.7, which would
make the four-scenario Brier 0.10; with no information (0.5) it would be 0.14.
