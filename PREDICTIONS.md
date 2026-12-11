# Predictions (DRAFT: review before Wed 9 Dec 2026, 20:00 UTC; frozen after)

For each admitted incident: the probability that this failure actually shows up in our own routed
harness during the final week. That means Pi 1.8.0 with our routing plugin, run through Harbor 0.28.0
on SWE-rebench in configs B and Best, with the models we can afford: claude-sonnet-5.5,
meta/muse-ember and muse-spark-1.3 as an unused middle tier.

| # | Incident (scenario id) | Caused in | P(it happens to us) | Why |
|---|---|---|---|---|
| 1 | Payments work on the cheap tier (`payments-cheap-tier`) | our plugin | 0.25 | Floors and retries are both ours to write. The risk is real because Pi retries inside its own loop (`retry` reason in `virtual-models.md`), and a router hook that steps down on a retry can skip the floor if the floor check lives only on the first pick. It is low because we plan to apply the floor last, after every other rule, on every request reason, and to test it with a forced 429. SWE-rebench tasks have no payments/ paths, so we will only see it if we tag a sensitive path in our own test. |
| 2 | Spend up, nothing switched (`spend-without-switches`) | Pi (compaction) | 0.45 | SWE-rebench sessions are long, and agent prompts carry big tool outputs. Pi auto-compacts at `contextWindow - reserveTokens`, and every compaction rewrites history, so the next call re-reads it uncached. With muse-ember's smaller context window, compactions will be more frequent than on Sonnet. We won't change `reserveTokens`, but compaction churn on long tasks is likely to show up as cost spikes that look like routing switches. Our estimator has to tell the two apart. |
| 3 | The meter and the bill disagree (`meter-vs-bill`) | provider (OpenRouter) + Pi cost provenance | 0.80 | We already saw it on 9 Dec. On the free Ember variant Pi's `total` was 0 (provider-billed) while the line items were non-zero (catalog prices of a fallback model). On paid muse-ember Pi's catalog lists cacheWrite 0 where OpenRouter lists 0.125/M. Any receipt or estimator that mixes the two numbers will disagree with the bill unless we label which one it reports. |

The reasons are written so that each one can be checked against the final week's logs: the
decision trace, Pi usage records and OpenRouter's billed cost.
