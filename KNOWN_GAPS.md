# Known gaps

Everything we know is missing, weak or simplified. If grading finds a gap that is not here, that is our
mistake.

## Evaluation

1. **Five held-out tasks, one counted run each.** Pass rates are out of 5. A one-task difference
   between A, B and Best is within run-to-run noise: A passed `copier-org__copier-2646` in one trial
   and failed it in the clean rerun (FAILURES F11). We did not run repeats before the deadline.
2. **Turn cap.** Every configuration runs with `max_turns=80` (`scripts/run_config.sh`). A task that
   needs more turns fails in all three configurations alike. It is a cap on effort, not part of the
   model's ability.
3. **Free tiers, not paid APIs.** Rate limits, dropped connections and their retries add latency that
   a paid account would not see. Latency and wall-clock figures include these waits.
4. **Reference cost, not money spent.** We paid $0. Costs are the provider-reported tokens priced at
   list prices checked on 11 Dec 2026. Free tiers may cache differently from paid tiers, so the cache
   hit rates are what the free routes reported.
5. **Tuning was thin.** The router's thresholds were tuned on very few non-held-out runs
   (`a2aproject__a2a-python-472`). `turns_without_progress` moved from 4 to 8 after one tuning run
   showed the router stepping up during normal early exploration.
6. **Some trials were rerun.** Five trials ended for machine reasons (out of memory with 6 containers
   at once, a failed installer download) and were rerun with at most 3 containers. Each is listed
   under "Trials not counted" in RESULTS.md with its reason. The reruns ran later in the evening, so
   A and Best did not all run at the same hour as B.
7. **B ran on an earlier day's setup.** B's five trials ran before the retry budget was raised to 8
   (`config/settings.json`). None of them had a failed call, so the setting would not have changed them.

## Model pool

8. **One API host.** A and B are made by different companies (StepFun and NVIDIA), but both are
   served through NVIDIA's API catalog, with one key. The brief and the tutors ask for two
   providers. We tried other hosts first: Gemini 4 Hydrogen on Google AI Studio's free tier allows 20
   requests a day (one SWE task needs 30–80), and Mistral's own API returned 402 "You need a
   subscription" on our key. A shared host means a shared rate limit and correlated outages, which
   routing across hosts would avoid.
9. **The pool changed twice, chosen by test.** GLM-5.3 Flash was the first cheap model; NVIDIA's
   endpoint dropped every connection and timed out on a 34K-token request, so Nemotron 3.5 Super
   replaced it. Mistral Large 4 was the strong model until NVIDIA's endpoint failed almost every call
   (`evidence/mistral-dropped-connections/`); Step 5 replaced it at 19:20 UTC on 11 Dec, and A and
   Best were rerun in full. Each candidate had to fix a 3-bug fixture through Pi before it was used.
10. **Step 5's price is for `stepfun/step-5`.** NVIDIA serves `step-5-preview`; we price it at the
    OpenRouter list price of Step 5. If the preview differs, A's and Best's reference costs move with it.
11. **Cache prices are list prices.** NVIDIA's free API reports cached tokens, but whether it would
    bill them at the cache-read price is not something we can observe at $0.

## Router

12. **The score engine is not trained.** Its logistic weights (`SCORE_WEIGHTS` in `core.ts`) are set by
    hand. There were too few labelled runs to fit them. It is a second engine behind the same
    interface, not a learned model. Held-out runs used the `rules` engine.
13. **No hosted decision model.** We had no TypeSafe/Jev key, so neither engine calls an LLM.
14. **One place touches the request.** After a switch to Gemini, the plugin adds a placeholder
    `thoughtSignature` to earlier tool calls that lack one (`before_provider_request`). Without it,
    Gemini 4 rejects the request (400). The placeholder is observed behaviour, not documented by
    Google (`evidence/gemini-thought-signature/`). The final pool has no Gemini model, so it never fired
    in held-out runs.
15. **New-token estimate is rough.** Tokens added since the last call are estimated as characters ÷ 4.
    Over 240 held-out Best calls the estimate was 0.90 of the actual input cost at the median (p10
    0.59, p90 1.10), so a switch looks about 10% cheaper than it is.
16. **Cache lifetime is assumed.** 300 s for both models. The router learns only whether a route
    caches at all, not how long the cache lives.
17. **Signals are text heuristics.** "Failing tests" is detected from pytest-style output and exit
    codes. Other test runners may be missed.
18. **No sub-task ran in the held-out runs.** The second routing level works (`evidence/subtask-delegate/`),
    but the router cannot force it: the agent decides whether to call `delegate`, and in the five
    held-out Best runs it never did. The held-out evidence is for call-level routing only.
19. **Floors match paths by substring** (`payments/`, `auth/`, …). A sensitive file elsewhere is not
    covered. The held-out repositories have no such paths, so floors did not fire in held-out runs.
20. **Step-up and fallback can ping-pong.** When the strong route drops a connection, the retry rule
    falls back to the cheap model; if trouble signals are still on, the next call steps up again.
    Only the cap on switches per task (6) stops it. It happened in the superseded Mistral-era runs,
    not after the move to Step 5. A cool-down after a failed step-up would be better.

## Interim

21. **PREDICTIONS.md has no probability for the fourth interim scenario** ("Three keys, still rate
    limited"). It was added on 9 Dec after the predictions were frozen.
