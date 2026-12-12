# Memo: should we route models inside Pi?

To: VP Engineering, Copperline · From: the Routed Harness team · 12 Dec 2026

**Recommendation: do not make the router the default yet. Offer it as opt-in, with the off switch
documented, and decide after a 30-task run.** On five held-out tasks it passed as many as the strong
model pinned (2 of 5 each) for 20% less at list prices ($1.70 against $2.12), but it took longer per
task and it passed a different pair of tasks. That is a cost saving with equal quality on this
sample, not proof that it is better.

## What routing saved and cost on these tasks

Five held-out SWE-rebench tasks, each run three ways: A = the strong model pinned (Step 5), B = the
cheap model pinned (Nemotron 3.5 Super), Best = our router. Money spent: **$0** (free tiers). The
figures below are reference costs, the provider-reported tokens at public list prices (checked
11 Dec 2026), so they show what the same work would cost on a paid account.

| | Passed | Reference cost | Cost per passed task |
|---|---|---|---|
| A, strong model pinned | 2/5 | $2.12 | $1.06 |
| B, cheap model pinned | 1/5 | $0.35 | $0.35 |
| Best, router | 2/5 | $1.70 | $0.85 |

- **Saved:** $0.42 (20%) against A, or $0.21 per passed task. The cheap model alone (B) is cheapest
  but passed only 1 task.
- **Cost:** Best took longer (median 25.7 min per task against 14.3 for A) and made more calls
  (337 against 291), partly from waits on the free tier's rate limits. 68% of its calls ran on the
  strong model: once a task showed trouble, the router stepped up and mostly stayed there.
- **Where it did worse:** on pyinfra, A passed and Best failed. On copier, Best passed and A failed.
  RESULTS.md lists every task where Best did worse than A.
- **One task is not passable here:** the official fix for ytmusicapi also fails, because its tests
  call the live YouTube Music API (`evidence/oracle-heldout/`). So all three are really out of 4.

Five tasks with one run each cannot separate a one-task difference from noise: A passed one task
in one run and failed it in the next. Read the table as "what happened here", not as a rate.

**What we did not expect.** For three hours on 11 Dec the free endpoint of our first strong model
(Mistral Large 4) dropped almost every call. Every pinned run ended early; every routed run
finished, because on a failed call the router moves to the other model. Pinning puts the whole
session on one endpoint.

## What an engineer will see

- Nothing changes in how they use Pi. The model picker shows `router/auto`.
- `/route` explains the last decisions in plain words: which model ran each call, which rule fired
  ("2 failed commands in a row: step up"), and what staying would have cost.
- At the end of every task, a receipt (`/route receipt`, also written as `receipt.md`): the model
  mix, the reference cost, the cache hit rate, the number of switches and, labelled as an
  estimate, what the same tokens would have cost pinned to the strong model.
- Every decision is one line in a JSONL trace, so a disputed decision can be replayed later.

## How to turn it off

- In a session: `/route off`. Pi pins to the strong model at once; `/route on` resumes.
- For every session: set `ROUTER_OFF=1`, or `enabled: false` in `policy/route-policy.yaml`.
- Or start Pi without the plugin. Tested: `evidence/off-switch/`.

## Risks and ask

- **Small sample.** Decide on a company-wide default only after about 30 tasks.
- **Shared upstream.** The tiers use two API providers (NVIDIA, OpenRouter), but OpenRouter runs
  our free cheap model on NVIDIA's servers. In production, use models served by different hosts.
- **Hand-set thresholds.** Tuned on few runs; the traces and `scripts/replay.ts` let us retune them
  on real sessions and check a policy change against past runs before shipping it.

**Ask:** approve opt-in use with the receipt shown in every session, and a 30-task run on two
providers. Make it the default only if that run shows equal pass rate at lower cost per passed task.
