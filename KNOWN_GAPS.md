# Known gaps

Everything we know is missing, weak or simplified. If grading finds a gap that is not here, that is our
mistake.

## Evaluation

1. **Five held-out tasks, one run each.** Pass rates are out of 5. A one-task difference between A, B
   and Best is within run-to-run noise. We did not run repeats, because free-tier daily limits and
   10–30 minute tasks did not allow it before the deadline.
2. **Turn cap.** Every configuration runs with `max_turns=80` (`scripts/run_config.sh`). A task that
   needs more turns fails in all three configurations alike. It is a cap on effort, not part of the
   model's ability.
3. **Free tiers, not paid APIs.** Rate limits (429), provider errors (503) and their retries add
   latency that a paid account would not see. Latency and wall-clock figures include these waits.
4. **Reference cost, not money spent.** We paid $0. Costs are the provider-reported tokens priced at
   list prices checked on 11 Dec 2026. Free tiers may cache differently from paid tiers, so the cache
   hit rates are what the free routes reported.
5. **Tuning was thin.** The router's thresholds were tuned on very few non-held-out runs
   (`a2aproject__a2a-python-472`). The `turns_without_progress` threshold moved from 4 to 8 after one
   tuning run showed the router stepping up during normal early exploration.

## Model pool

6a. **One API host.** A and B are made by different companies (StepFun and NVIDIA), but both are
   served through NVIDIA's API catalog, with one key. The brief and the tutors ask for two
   providers. We tried two hosts first: Gemini 4 Hydrogen on Google AI Studio's free tier allows 20
   requests a day (one SWE task needs 30–80), and Mistral's own API returned 402 "You need a
   subscription" on our key. Shared host means a shared rate limit and correlated outages, and one
   failure mode routing across hosts would avoid. The first tuning runs used Gemini and
   Nemotron and are kept in `jobs/superseded/` (not committed) and `evidence/`.
6c. **Model pool chosen by test.** GLM-5.3 Flash was the first cheap model; NVIDIA's endpoint dropped
   every connection and timed out on a 34K-token request, so it was replaced the same day. Each
   candidate had to fix a 3-bug fixture through Pi (`.smoke/fixture`). Mistral Large 4 passed it but
   NVIDIA's endpoint then failed almost every call (`evidence/mistral-dropped-connections/`), so the
   strong model became Step 5 at 19:20 UTC on 11 Dec, and A and Best were rerun in full. B did not change.
6d. **Step 5's price is for `stepfun/step-5`.** NVIDIA serves `step-5-preview`; we price it at the
   OpenRouter list price of Step 5. If the preview differs, A's and Best's reference costs move with it.
6b. **Cache prices are list prices.** NVIDIA's free API reports cached tokens, but whether it would
   bill them at the cache-read price is not something we can observe at $0.

## Router

6. **The score engine is not trained.** Its logistic weights (`SCORE_WEIGHTS` in `core.ts`) are set by
   hand. There were too few labelled tuning runs to fit them. It is a second engine behind the same
   interface, not a learned model.
7. **No hosted decision model.** We had no TypeSafe/Jev key, so neither engine calls an LLM.
8. **One place touches the request.** After a switch to Gemini, the plugin adds a placeholder
   `thoughtSignature` to earlier tool calls that lack one (`before_provider_request`). Without it,
   Gemini 4 rejects the request (400). The placeholder is observed behaviour, not documented by
   Google (`evidence/gemini-thought-signature/`). If Google stops accepting it, cross-provider step-ups
   to Gemini fail again.
9. **New-token estimate is rough.** Tokens added since the last call are estimated as characters ÷ 4.
   The estimator's error against reported usage is in `traces/` (`estimate_check`) and RESULTS.md.
10. **Cache lifetime is assumed.** 300 s for both models. The router learns only whether a route
    caches at all, not how long the cache lives.
11. **Signals are text heuristics.** "Failing tests" is detected from pytest-style output and exit
    codes. Other test runners may be missed.
12. **The sub-task tool depends on the model calling it.** The router cannot force a sub-task; the agent
    decides whether to `delegate`. If it never does, the second routing level does not appear in that
    task's trace.
13. **Floors match paths by substring** (`payments/`, `auth/`, …). A sensitive file elsewhere is not
    covered. The held-out repositories have no such paths, so floors did not fire in held-out runs.

15. **Step-up and fallback can ping-pong.** When the strong route drops a connection, the retry rule
    falls back to the cheap model; if trouble signals are still on, the next call steps up again.
    Only the cap on switches per task (6) stops it (`evidence/subtask-delegate/`). A cool-down after
    a failed step-up would be better.

## Interim

14. **PREDICTIONS.md has no probability for the fourth interim scenario** ("Three keys, still rate
    limited"). It was added on 9 Dec after the predictions were frozen.
