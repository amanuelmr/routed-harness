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

## Interim

14. **PREDICTIONS.md has no probability for the fourth interim scenario** ("Three keys, still rate
    limited"). It was added on 9 Dec after the predictions were frozen.
