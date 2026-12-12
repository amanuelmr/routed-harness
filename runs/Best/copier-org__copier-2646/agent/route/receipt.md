# Routing receipt: copier-org__copier-2646__367WGfP

Policy 1.4.0, engine `rules`, mode route.

| Model | Calls | Uncached in | Cache read | Cache write | Output | Reference cost |
|---|---|---|---|---|---|---|
| openrouter/nvidia/nemotron-3.5-super-vl:free | 23 | 191588 | 763136 | 0 | 16379 | $0.0517 |
| nvidia/stepfun-ai/step-5-preview | 54 | 167350 | 2170240 | 0 | 20147 | $0.4388 |
| nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b | 4 | 84467 | 225472 | 0 | 582 | $0.0175 |

- Actual spend: **$0** (free tiers). Reference cost at list prices: **$0.5079**.
- Cache hit rate: **87.7%** of prompt tokens read from cache.
- Switches: **5**.
- If pinned to configuration A's model (Step 5): **~$0.8595**. This is an estimate: same tokens and cache reads, priced at A's rates.
