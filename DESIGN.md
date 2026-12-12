# Design

Pi 1.8.0 extension (`plugin/src`), Harbor 0.28.0 adapter. Pool: Step 5 (strong) on NVIDIA; Nemotron
3.5 Super (cheap) on OpenRouter, with NVIDIA as its second route.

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

`Engine.suggest(features, current, policy) -> { tier, effort, confidence, why }`. Neither engine
calls an LLM; `ROUTER_ENGINE` swaps them with no policy change:

- **rules**: the step-up thresholds from the policy, read as advice.
- **score**: a logistic score over the same features (failed-command run, failing tests after an
  edit, same-file edits, turns without progress, prefix over 80k). The weights are set by hand, not
  trained (KNOWN_GAPS.md).

The engine's answer is advice only. `decide()` applies the floors before and after it, so no answer
can go below a floor. Text in the task can only add a floor path, never remove one.

## Two levels of routing

| Level | When | Context the work receives | What it costs |
|---|---|---|---|
| Between LLM calls | every request in the session | Pi's own context, untouched: system prompt, tools, full history | the next call's input; a switch rebuilds the prefix at full price |
| Sub-task (`delegate` tool) | when the agent hands off a self-contained job | a written spec only (goal, known facts, files, constraints, done-when; max 6,000 chars), in a fresh `pi -p --no-session` process | the spec plus the child's own calls; no cache to lose, so any model is free to pick |

The plugin assembles context only for sub-tasks. It never rewrites a main-session request: it
registers no `context`, `context_with_system` or `before_provider_request` hook, so Pi's history and
prefix reach the provider exactly as Pi built them.

## Switch-cost model

Before each call, with P = prefix tokens (the last request's input + cache reads + output), N = new
tokens since then (chars/4), and prices per token from the policy:

- stay = P × cache_read (if the cache is warm) or P × input (if cold), + N × input
- switch = (P + N) × max(input, cache_write) of the new model; it has no cache for this prefix
- warm = no compaction since the last call, AND the last call is younger than the cache lifetime,
  AND the route has shown cache reads (learned from reported usage; see below)
- payback = (switch − stay) ÷ (per-call saving once both caches are warm, including expected output)

Both estimates are logged before the call; after it, the input cost from the reported usage is
logged next to them (`estimate_check`). **Against reported usage** over 334 held-out Best calls the
estimate was a median 0.94 of actual (p10 0.51, p90 1.01): it runs low because new tokens are
counted as chars/4 and output is not known in advance. The brief's example (60k prefix, read 0.05×,
write 1.25×) gives stay 3,000 vs switch 15,000 token-equivalents (unit test).

On our pool (per 1M tokens: Step 5 $1.00 in / $0.10 cache read / $2.70 out; Nemotron 3.5 Super $0.15 /
$0.02 / $0.47; neither lists a write premium, so write = input), with a 30k warm prefix and ~600 output
tokens a call: **step-up** costs $0.030 against $0.0006 to stay (~50×) and never pays back in money,
so it needs a trouble signal. **Step-down** costs $0.0045 against $0.0030, and each later call saves
~$0.0037, so it pays back after one call (the policy allows up to 5).

**When a step-up pays, measured.** It pays in tasks, not tokens. On `copier-org__copier-2646` Best
had gone 9 turns without progress; at turn 9 (`traces/copier-org__copier-2646.jsonl`, line 11) staying
was estimated at $0.0003 and switching at $0.0121, reported $0.0114. B, which stayed on the cheap
model, spent $0.092 over 81 calls on that task and failed; Best paid about one cent once and passed.
A failed task wastes all it spent, so after a trouble signal the switch is the cheaper path to a pass;
without one, staying wins.

**Cache behaviour is learned:** after two warm calls over 1,024 tokens with no cache reads, a
route's prefix is priced at full input (`cache_observed_on_route`). Real tasks read 91–97% from cache.

**Effort or switch?** Changing reasoning effort on the same model kept the cache in our runs: on
the calls right after an effort change, NVIDIA's Nemotron read a median 89% of the prompt from cache
(17 calls, none at 0) against 92% with no change (`traces/`). Pi sends effort as a request setting,
not in the prefix, so the policy tries effort first and prices it as staying.

## What a switch loses

- The old model's **prompt cache**: the prefix is paid again at full price.
- The old model's **thinking blocks**: Pi replays reasoning only to the same provider and model
  (`pi-ai`, `isSameProviderAndModel`), so after a step-up Step 5 sees Nemotron's actions, not its
  reasoning. The same holds between Nemotron's two routes (OpenRouter and NVIDIA).
- **Signatures**: a switch into Gemini 4 failed with a 400 (missing thought signatures on earlier
  tool calls). Rather than edit the history, the policy refuses such a model as a switch target
  (`checkPolicy`; `evidence/gemini-thought-signature/`).
- **Formatting**: tool calls are re-serialised for the new API.

Each switch record carries `what_switch_loses`.

## Compaction

Compaction is a **cache reset**: on `session_compact` the plugin marks the next call cold (the new
history shares no prefix with the cached one), prices it at full input, and treats it as a free
moment to switch; the summary call itself goes to the cheap model (`direct-call`). No held-out
task compacted (262K windows), so this path is tested by unit test only.

## Does a model change apply at the next LLM call?

Yes. `tests/switch/set-model-mid-run.ts` calls `pi.setModel()` after the first turn, and the next
request in the same run was answered by the new model (`evidence/switch-next-call/`). The router
does not need it: `route()` runs before every request, and each usage record names the route used.

## Errors and keys

Pi retries a failed call (8 times, same for A, B and Best); on the retry `route()` rests the route
(429: 60 s; 503, 413: 20 s) and takes the tier's next route (cheap: OpenRouter → NVIDIA), then the
other tier, never below a floor. Keys stay in git-ignored `sandbox/keys.env`; `config/models.json`
names them only as `$VAR`.

## Logs, replay and tests

Each call writes a `decision` record before it and a `usage` record after it; `scripts/results.py`
joins them by `decision_id`, with the task outcome, into `traces/`. `scripts/replay.ts` re-runs
`decide()` on recorded inputs under any policy or engine. Tests: 9 unit tests, a 3-bug fixture each
model had to fix through Pi, and the held-out tasks in all three configurations.
