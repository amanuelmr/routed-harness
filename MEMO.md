# Memo: should we route models inside Pi?

To: VP Engineering, Copperline · From: the Routed Harness team · 12 Dec 2026

**Recommendation: offer the router as opt-in now; do not make it the default until a 30-task run
confirms it.** On five held-out tasks it passed as many as the strong model pinned (2 of 5 each) for
20% less at list prices, but it was slower and passed a different pair of tasks. That is a saving
at equal quality on a small sample, not proof that it is better.

## What routing saved and cost

Five SWE-rebench tasks, each run three ways. Money spent: **$0** (free tiers). Costs below are the
provider-reported tokens at public list prices (11 Dec 2026).

| | Passed | Reference cost | Per passed task |
|---|---|---|---|
| A, strong model pinned (Step 5) | 2/5 | $2.12 | $1.06 |
| B, cheap model pinned (Nemotron 3.5 Super) | 1/5 | $0.35 | $0.35 |
| Best, router | 2/5 | $1.70 | $0.85 |

- **Saved** $0.42 (20%) against A. B is cheapest but passed only one task.
- **Cost:** a median 25.7 min per task against 14.3 for A, partly waits on free-tier rate limits.
  68% of calls ran on the strong model: once a task showed trouble, the router stepped up.
- **Worse than A** on pyinfra (A passed, Best failed); better on copier. RESULTS.md lists each case.
- One task (ytmusicapi) fails even with the official fix, because its tests call a live API.
- When our first strong model's endpoint failed for three hours, every pinned run died and every
  routed run finished, because the router falls back to the other model.

## What an engineer will see

Pi works as before, on the model `router/auto`. `/route` explains recent decisions in plain words:
the model, the rule that fired, and what staying would have cost. Each task ends with a receipt
(`/route receipt`): model mix, reference cost, cache hit rate, switches. Every decision is one
trace line that can be replayed.

## How to turn it off

`/route off` in a session (pins the strong model; `/route on` resumes), `ROUTER_OFF=1` or
`enabled: false` in the policy for everyone, or start Pi without the plugin
(`evidence/off-switch/`).

## Risks and ask

Five tasks is a small sample; thresholds were set by hand on few runs; our free cheap model runs on
NVIDIA's servers even through OpenRouter. **Ask:** approve opt-in use and a 30-task run; make it the
default only if it keeps the pass rate at a lower cost per passed task.
