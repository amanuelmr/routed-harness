# Memo: should we route models inside Pi?

To: VP Engineering · From: the Routed Harness team · 12 Dec 2026

**Recommendation: adopt the router as an opt-in default for coding sessions now, with the off switch
on, and decide on making it the default for everyone after a 30-task run.** On our five held-out
tasks it passed 3 of 5 against 2 for the strong model pinned (A) and 1 for the
cheap model pinned (B), at $1.02 reference cost against $2.12 for A. That is half the cost of the strong
model and one more task passed. Five tasks cannot prove it is better; they do show it was no worse
here, cost less, and kept working when a provider failed.

## What we found

1. **Cost.** Best spent $1.02 at list prices for the five tasks; A spent $2.12 (B: $0.27). 55% of
   calls (132 of 240) went to the cheap model; the router pays for the strong model only when a
   session shows trouble: two failed commands in a row, failing tests after an edit, the same file edited three
   times, or eight turns without progress. Every switch is priced before it is made, including the
   warm cache it would give up.
2. **Quality.** Pass counts: A 2/5, B 1/5, Best 3/5. One task is within noise at this sample
   size: the strong model itself passed one task in one run and failed it in the next. We do not
   claim the router beats the strong model; we claim it did not lose to it here, at half the cost.
3. **Reliability, the result we did not expect.** For three hours on 11 Dec, the free endpoint for
   our first strong model (Mistral Large 4) dropped almost every call. Every pinned run ended early;
   every routed run finished, because the router falls back to the other model when a call fails.
   Pinning one model puts the whole session on one endpoint.
4. **Hidden switching costs are real.** Switching models in Pi drops the old model's reasoning and,
   for Gemini, breaks tool-call history outright (a 400 error we found and patched). A router has to
   know what a switch loses, not only what it saves.

## What it costs to run

$0 in money: every model ran on free tiers. All costs above are reference costs, the same tokens at
public list prices (checked 11 Dec 2026). The router adds one decision per call (microseconds, no
LLM) and one JSONL trace line per call.

## Risks

- **Small sample.** Five tasks, one run each. Decision on a wider default needs about 30 tasks.
- **Shared upstream.** The two tiers use two providers (NVIDIA and OpenRouter), but OpenRouter's free copy
  of our cheap model runs on NVIDIA's servers. In production, put the two tiers on models served by
  different hosts so an outage at one does not take both.
- **Hand-set thresholds.** The step-up rules were tuned on very few runs; the trace and replay
  tooling (`scripts/replay.ts`) let us retune them on real sessions without guessing.

## Ask

Approve opt-in use for the team, with the receipt (`/route receipt`) visible in every session, and a
30-task evaluation on two providers before the router becomes the default.
