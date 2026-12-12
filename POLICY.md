# Routing policy, version 1.4.1

The policy file is `policy/route-policy.yaml`. This page explains each rule in plain words. The
decision engine only gives advice; these rules decide. Every rule below has code behind it
(`plugin/src/core.ts`, function `decide`, unless noted), and every decision in `traces/` names the
rule that fired.

## Models we may use

| Tier | Model | Made by / served by | List price per 1M tokens (input / output / cache read) | Used as |
|---|---|---|---|---|
| strong | Step 5 | StepFun / NVIDIA API catalog (`step-5-preview`) | $1.00 / $2.70 / $0.10 | configuration A, and hard moments in Best |
| cheap | Nemotron 3.5 Super | NVIDIA / **OpenRouter** (`:free`), with NVIDIA's API catalog as second route | $0.15 / $0.47 / $0.02 | configuration B, and the default in Best |

The strong model costs **6.7×** the cheap one per input token and **5.7×** per output token. Prices are
OpenRouter's public list prices, checked 11 Dec 2026. We pay **$0**: NVIDIA's free API access for A, OpenRouter `:free` for B.

**A model must accept a session another model started.** Gemini 4 rejects earlier tool calls it did
not sign (a 400, `evidence/gemini-thought-signature/`). The plugin does not edit the history to get past
that, so the policy refuses such a model: mark it `requires_own_tool_signatures: true` and the plugin will
not load the policy (`checkPolicy` in `plugin/src/core.ts`, unit-tested). Neither model in this pool needs it.

**Two providers.** A is called through NVIDIA's API (`integrate.api.nvidia.com`, key `NVIDIA_API_KEY`); B through
OpenRouter (`openrouter.ai`, key `OPENROUTER_API_KEY`). Separate keys, quotas, rate limits and errors. OpenRouter
forwards this free model to NVIDIA's own servers (its endpoint list shows one host, `Nvidia`), so a deep NVIDIA outage
could reach both; we found no free non-NVIDIA host that worked from our region (KNOWN_GAPS 8).

**Checked before use (12 Dec 2026), as the tutors ask:**

| Route | Full first request | Tool call finished | Usage reported | Limits read |
|---|---|---|---|---|
| A: NVIDIA, `stepfun-ai/step-5-preview` | 33,428 tokens, HTTP 200 in 5 s | yes, 3-bug fixture fixed in 22 s | yes | NVIDIA free API: no daily cap shown; we saw dropped connections on another model, none on Step 5 |
| B: OpenRouter, `nvidia/nemotron-3.5-super-vl:free` | 41,748 tokens, HTTP 200 in 13 s, cost $0 | yes, 3-bug fixture fixed in 11 s, 4 tool calls | yes | 1,000 requests/day (account has bought $10 of credit, unspent), 20 requests/min per free model |
Every cost we report is a **reference cost**: what the same tokens would cost at these list prices.

Why not Gemini: we started with Gemini 4 Hydrogen as the strong model. Its free tier allows **20
requests per day** per project (AI Studio rate-limit page; a 429 in our tuning run said "limit: 20"),
and one SWE task takes 30–80 calls. Gemma 4 on the same free tier allows 16K input tokens per minute,
below a single SWE request. See KNOWN_GAPS.md.

Each model can have more than one **route** (API key or provider). On a 429 (rate limit), a 503
(provider busy), a 413 (request too large) or a call slower than the latency target, the router rests
that route and uses the next one. If every route of a model fails, it moves to the other model,
unless a floor forbids it (`plugin/src/index.ts`, retry branch of `route()`). In this version each
model has one route.

## The rules, in the order they are checked

Every task starts on the **cheap** model at **medium** reasoning effort (`default_tier`,
`default_effort`). The **pinned** model, used when routing is off, is the strong one (`pinned_model`).

1. **Routing off.** If `enabled: false`, `ROUTER_OFF=1` is set, or someone typed `/route off`, every
   call goes to the pinned model (configuration A's model). Rule name: `routing-off`.
2. **Floors.** Work on sensitive code (`payments/`, `auth/`, `billing/`, `security/`) always uses the
   strong model. This applies whether the path appears in the task or in a file the agent reads or
   edits. The engine cannot lower a floor, and text in the task can only *raise* one: naming a
   payments file sends work up, and no sentence can send it down. Rule name: `floor`.
3. **Step up when the run is in trouble.** Any one of these is a trouble signal:
   - 2 failing shell commands in a row
   - tests still failing after an edit
   - the same file edited 3 or more times within 8 turns
   - 8 turns with no successful edit and no passing test (exploring code at the start is normal)

   On a trouble signal the router checks, in this order:
   1. **Switch limit.** If the task has already switched **6** times, it only raises effort
      (`max-switches`).
   2. **Effort first.** If effort has not been raised yet, it **raises reasoning effort on the same
      model** (`step-up-effort`), because that keeps the prompt cache.
   3. **Cost ceiling.** If the task's reference cost has passed **$1.00**, it raises effort and does
      not switch to the strong model (`cost-ceiling`). Floors still apply.
   4. Otherwise it **switches to the strong model** (`step-up`). This is allowed even when the cache
      is warm, because a failed task costs more than one cache rebuild.
4. **Step down when things are calm.** After **3 calm turns** on the strong model, the router moves
   back to the cheap model (`step-down`), but only if the move pays:
   - Right after a compaction, or after an idle gap longer than the cache lifetime, the cache is cold
     and switching costs nothing extra. This is a free moment.
   - Otherwise, the cheaper model has to pay back the cache rebuild within **5 calls**. If not, the
     router stays (`no-switch-warm-cache`).
5. **No flip-flopping.** Do not step down within **2 turns** of the last switch (`no-switch-recent`),
   and not before 3 calm turns (`no-switch-calm`).
6. **Effort back down.** On the same model, effort returns to medium after 3 calm turns
   (`effort-down`).
7. **Otherwise stay** (`stay`).

## Other rules

- **Latency target, 60 s.** If a route takes longer than 60 seconds on one call, the router rests it
  for 2 minutes and uses the next route of the same model (`plugin/src/index.ts`, `latency_rule` in
  the trace). It applies only to a model with more than one route; today that is the cheap model.
- **Provider errors.** When a call fails, Pi retries it. On the retry, a 429 (rate limit) rests that
  route for 60 seconds and a 503 (provider busy) or 413 (request too large) for 20 seconds, and the
  call goes to the same model's next route: for the cheap model, OpenRouter, then NVIDIA
  (`retry-<error>-next-route`). If the model has no other route, the call goes to the other model
  (`retry-<error>-other-provider`), except that it never moves below a floor.
- **Sub-tasks** (the `delegate` tool) start on the **cheap** model in a fresh context with a written
  spec. They go to the **strong** model when the spec names a floor path or the sub-task is
  `implement` (`plugin/src/index.ts`, `delegate`).
- **Calls outside the agent loop**, such as Pi's compaction summaries, go to the cheap model
  (`direct-call`).

## How to change this policy

Edit a number in `policy/route-policy.yaml` and bump `version`. Then replay the old traces against
the new policy: `node scripts/replay.ts traces/*.jsonl` shows every decision that would change. A
change is kept only if the held-out evidence says the new version is better.

## Versions

- **1.4.0** (12 Dec): the pool and every rule above; all held-out runs in RESULTS.md used it.
- **1.4.1** (12 Dec, after the held-out runs): adds the signature check at load and removes the
  optional request patch for Gemini. No decision changes: `node scripts/replay.ts traces/*.jsonl`
  reports 0 of 337 changed.
