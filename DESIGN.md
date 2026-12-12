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

`route()` returns a physical model and thinking level. Pi stores our state (tier, effort, switch count,
calm turns) on the session branch, so it survives compaction. Every decision and every reported usage
is one JSONL line in `/logs/agent/route/decisions.jsonl`, copied to `traces/` with the task outcome.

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

When a switch pays (brief's example, 60k prefix, cache read 0.05× and write 1.25× of input):
staying costs 3,000 token-equivalents, switching to a model at one fifth of the price costs 15,000,
5× dearer (unit test `switch cost`). It pays only (a) when the cache is already cold: after a
compaction, an idle gap past the cache lifetime, or a new sub-task; or (b) over enough later calls
on the cheaper model. On our pool, output dominates: strong output costs 6.25× cheap output.

**Observed, and corrected:** in tiny smoke prompts (about 2k tokens) neither NVIDIA nor OpenRouter `:free`
reported cache reads. On a real task NVIDIA's Nemotron route read **92%** of prompt tokens from cache
(tuning run `tune-b2-a2a472`, 51 calls). So we do not hard-code cache behaviour: after two warm calls
over 1,024 tokens with no cache reads, the router prices that route's prefix at full input price; until
then it trusts the policy. The trace records `cache_observed_on_route` for each call.

## What a switch loses

- The old model's **prompt cache**: the prefix is paid again at full price.
- The old model's **thinking blocks**: Pi drops reasoning from a different model when replaying
  history (`pi-ai`, `isSameProviderAndModel`). Both models reason, but Pi does not replay one model's reasoning to another, so after a
  step-up the strong model sees Nemotron's actions but not its reasoning.
- **Signatures across providers**: when we tried Gemini 4 as the strong model, a switch into Gemini
  failed with a 400, because Gemini requires a thought signature on earlier tool calls and Pi only
  forwards signatures from the same model. The plugin fills them in for Gemini payloads
  (`evidence/gemini-thought-signature/`). The current pool uses OpenAI-style APIs only (NVIDIA, OpenRouter),
  where the patch never fires.
- **Provider formatting**: tool calls and reasoning are re-serialised for the new API
  (google-generative-ai vs openai-completions).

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

429 → Pi backs off and retries; on the retry `route()` rests that route for 60 s and takes the next
route (second key or provider). 503 → the same, rested for 20 s. 413 → the next provider. Only when every
route of a tier fails does it change tier, never below a floor. Keys come from the host environment
into the task container. `config/models.json` references them as `$VAR`. No key file is committed.
Dropped connections (NVIDIA's "other side closed") count as `other`: the route is not rested, but a
tier with one route has nothing else to try, so the retry goes to the other model. Pi itself retries
8 times with a 5 s base backoff in every configuration (`config/settings.json`).

## Logs, replay and tests

Every LLM call writes two JSONL records to `decisions.jsonl`: a `decision` before the call (engine
inputs and output, the rule that fired, router state, the switch estimate) and a `usage` after it
(provider-reported input, cache read and write, output, latency, reference cost, estimate check).
`scripts/replay.ts` re-runs `decide()` on the recorded inputs and state, under the current or
another policy, and prints the decisions that change. Tests: 9 unit tests (`plugin/test`); a 3-bug
fixture each model had to fix through Pi before joining the pool; the five held-out SWE-rebench
tasks through Harbor in all three configurations.
