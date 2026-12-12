# Design

Pi 1.8.0 extension (`plugin/src`), Harbor 0.28.0 adapter (`harbor_ext/routed_pi.py`). Pool: Step 5
(strong) through NVIDIA's API, and Nemotron 3.5 Super (cheap) through OpenRouter with NVIDIA as its second
route; prices in `policy/route-policy.yaml`.

## Where decisions are made

```
Pi agent loop ──► before every LLM request Pi calls route() of the virtual model router/auto
                   │  computeFeatures(messages)      session signals, prefix size, cache age   (core.ts)
                   │  engine.suggest(features)       advice: tier, effort, confidence          (core.ts)
                   │  decide(policy, state, ...)     the policy decides; floors first and last  (core.ts)
                   │  estimateSwitch(...)            stay vs switch cost, logged before the call
                   ▼
             provider route (OpenRouter or NVIDIA) ──► message_end: reported usage
                                                                     logged against the decision id
```

`route()` returns a physical model and thinking level. Pi stores our state (tier, effort, switch
count, calm turns) on the session branch, so it survives compaction.

## Engines and their interface

`Engine.suggest(features, current, policy) -> { tier, effort, confidence, why }`. Both engines use no
LLM, and either can be chosen with `ROUTER_ENGINE` without touching the policy:

- **rules**: the step-up thresholds from the policy, read as advice.
- **score**: a logistic score over the same features (failed-command run, failing tests after an
  edit, same-file edits, turns without progress, prefix over 80k). The weights are set by hand, not
  trained (KNOWN_GAPS.md).

The engine's answer is advice only. `decide()` applies the floors before and after it, so no answer
can go below a floor. Text in the task can only add a floor path (`computeFeatures` scans user text
and tool paths for floor paths); it cannot remove one. A hosted decision model such as Jev was not
used: we had no TypeSafe key.

## Two levels of routing

| Level | When | Context the work receives | What it costs |
|---|---|---|---|
| Between LLM calls | every request in the session | Pi's own context, untouched: system prompt, tools, full history | the next call's input; a switch rebuilds the prefix at full price |
| Sub-task (`delegate` tool) | when the agent hands off a self-contained job | a written spec only (goal, known facts, files, constraints, done-when; max 6,000 chars), in a fresh `pi -p --no-session` process | the spec plus the child's own calls; no cache to lose, so any model is free to pick |

The plugin assembles context only for sub-tasks. It does not use `context`, `context_with_system`
or `before_provider_request` to rewrite requests, so Pi's context management and prefix stay intact.

## Switch-cost model

Before each call, with P = prefix tokens (the last request's input + cache reads + output), N = new
tokens since then (chars/4), and prices per token from the policy:

- stay = P × cache_read (if the cache is warm) or P × input (if cold), + N × input
- switch = (P + N) × max(input, cache_write) of the new model; it has no cache for this prefix
- warm = no compaction since the last call, AND the last call is younger than the cache lifetime,
  AND the route has shown cache reads (learned from reported usage; see below)
- payback = (switch − stay) ÷ (per-call saving once both caches are warm, including expected output)

Both estimates and the chosen one are logged before the call. After the call, the input-side cost from
the provider's reported `input`, `cacheRead` and `cacheWrite` is logged next to it (`estimate_check`).

The brief's example (60k prefix, read 0.05×, write 1.25×) gives stay 3,000 vs switch 15,000
token-equivalents (unit test). A switch pays when the cache is already cold (compaction, idle gap,
new sub-task) or over enough later calls on the cheaper model.

On our pool (per 1M tokens: Step 5 $1.00 in / $0.10 cache read / $2.70 out; Nemotron 3.5 Super $0.15 /
$0.02 / $0.47; neither lists a write premium, so write = input), with a 30k warm prefix and ~600 output
tokens a call: **step-up** (cheap → strong): stay $0.0006 + output, switch $0.030, so the switch call
costs ~50× the input of staying and never pays back in money; it is bought only for quality, which is
why it needs a trouble signal. **Step-down** (strong → cheap): stay $0.0030, switch $0.0045 (1.5×),
and each later call saves ~$0.0037 (input and output), so it pays back after one call; the policy
still waits for 3 calm turns and a payback within 5 calls.

**Cache behaviour is learned, not assumed.** Tiny prompts (~2k tokens) showed no cache reads; real
tasks read 92–97% of the prompt from cache. After two warm calls over 1,024 tokens with no cache
reads, a route's prefix is priced at full input (`cache_observed_on_route` in each record).

**Effort or switch?** Changing reasoning effort on the same model kept the cache in our runs: on
the calls right after an effort change, NVIDIA's Nemotron read a median 89% of the prompt from cache
(17 calls, none at 0) against 92% on calls with no change (`jobs/Best`, `traces/`). Pi sends effort as a
request setting, not in the prompt prefix. So the policy tries effort first (`try_effort_first`), and
prices an effort change as staying. A model switch always starts cold on the new model.

## What a switch loses

- The old model's **prompt cache**: the prefix is paid again at full price.
- The old model's **thinking blocks**: Pi replays reasoning only to the same provider and model
  (`pi-ai`, `isSameProviderAndModel`), so after a step-up Step 5 sees Nemotron's actions, not its
  reasoning. The same holds between Nemotron's two routes (OpenRouter and NVIDIA).
- **Signatures**: a switch into Gemini 4 failed with a 400, because Gemini requires a thought signature
  on earlier tool calls and Pi forwards them only from the same model. An optional patch, off by
  default, fills them in (`evidence/gemini-thought-signature/`); the final pool has no Gemini.
- **Provider formatting**: tool calls and reasoning are re-serialised for the new API.

Each switch decision in the trace carries `what_switch_loses`.

## Compaction

Pi compacts at `contextWindow − reserveTokens`, and the summary call is a `direct` request, which the
router sends to the cheap model. On `session_compact` the plugin marks the next call as **cold**:
the new history shares no prefix with the cached one. So the estimate prices it at full input, and
the policy treats it as a free moment to switch. The trace records a `compaction` event.

## Does a model change apply at the next LLM call?

Yes. `tests/switch/set-model-mid-run.ts` calls `pi.setModel()` at the end of the first turn. The next
request, in the same run, was answered by the new model (`evidence/switch-next-call/`). The router
itself does not rely on this: `route()` runs before every request, and the trace compares the route
chosen with the model the provider reports.

## Errors and keys

On a failed call Pi retries (8 times, 5 s base backoff, `config/settings.json`, same for A, B and
Best) and calls `route()` with reason `retry`. 429 rests that route for 60 s, 503 and 413 for 20 s, and
the call moves to the tier's next route: for the cheap tier, OpenRouter → NVIDIA. When a tier has no
route left (or a dropped connection, which rests nothing), the call goes to the other tier, never
below a floor. Keys stay in `sandbox/keys.env` (git-ignored), reach the task container as
environment variables, and appear in `config/models.json` only as `$VAR`.

## Logs, replay and tests

Every LLM call writes a `decision` record before the call (engine inputs and output, rule, router
state, stay and switch estimates) and a `usage` record after it (reported tokens, latency, reference
cost, estimate check). `scripts/results.py` joins them by `decision_id` with the task outcome into one
record per decision in `traces/`.
`scripts/replay.ts` re-runs `decide()` on the recorded inputs and state, under the current or
another policy, and prints the decisions that change. Tests: 9 unit tests (`plugin/test`); a 3-bug
fixture each model had to fix through Pi before joining the pool; the five held-out SWE-rebench
tasks through Harbor in all three configurations.
