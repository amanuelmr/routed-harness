# Routing receipt: subtask-smoke

Policy 1.2.0, engine `rules`, mode route.

| Model | Calls | Uncached in | Cache read | Cache write | Output | Reference cost |
|---|---|---|---|---|---|---|
| nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b | 11 | 30527 | 8672 | 0 | 1708 | $0.0056 |
| nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b (sub-task) | 2 | 3818 | 0 | 0 | 752 | $0.0009 |
| nvidia/mistralai/mistral-large-4-1t-a52b | 4 | 3704 | 3072 | 0 | 239 | $0.0033 |

- Actual spend: **$0** (free tiers). Reference cost at list prices: **$0.0098**.
- Cache hit rate: **23.6%** of prompt tokens read from cache.
- Switches: **3**.
- If pinned to configuration A's model (Mistral Large 4): **~$0.0289**. This is an estimate: same tokens and cache reads, priced at A's rates.
