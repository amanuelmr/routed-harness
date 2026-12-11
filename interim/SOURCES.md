# Sources

Each incident's mechanism, and each price or behaviour in the world, comes from one of these.
Aliases are used in the world and scenario text; the full reference is below.

## By alias

| Alias | What it supports | Where it is used |
|---|---|---|
| Pi compaction | Auto-compaction starts when `contextTokens > contextWindow - reserveTokens`. Default `reserveTokens` is 16384 and is set in `settings.json`. A compaction replaces older history with a summary. Summary requests disable prompt-cache writes. | Scenario 2 (`spend-without-switches`); world KB note `kb-cache` |
| Pi settings | `compaction.reserveTokens` is a documented settings key (default 16384). | Scenario 2 |
| Pi virtual models | Switching models between turns is allowed but loses the prompt cache and thinking signatures. | World description; scenario 2's decoy (model switches) |
| Pi cost provenance | Line items on a Pi usage record are catalog price × tokens. `cost.total` is what the provider billed when it reports a cost (`totalFromProvider`). For OpenRouter, `applyOpenRouterReportedCost` overwrites `total`. | Scenario 3 (`meter-vs-bill`): receipts that name the source of each number |
| Pi fallback model | For a model id Pi's catalog doesn't know, `buildFallbackModel()` copies the provider default (`moonshotai/kimi-k2.7-code` for OpenRouter) and keeps its prices. | Scenario 3's decoy receipt; observed run |
| Observed run, 9 Dec | 5 calls through OpenRouter to `meta/muse-ember-1.1:free`. Every call has `cost.total` 0 with `totalFromProvider: true`, line items above zero, and cacheWrite 0. cacheRead grew 116 → 1652 → 1780 → 2036 → 2164. | Scenario 3 (rests on behaviour we observed); world KB note `kb-cache` |
| OpenRouter prices | List prices per million tokens, checked 9 Dec 2026, through `/api/v1/models`. claude-sonnet-5.5: 2.00 / 0.10 / 2.50 / 10.00. muse-spark-1.3: 1.25 / 0.15 / – / 4.25. muse-ember: 0.10 / 0.004 / 0.125 / 0.50 (input / cache read / cache write / output). | World description, scenario 2 |
| Prompt caching prices A | Anthropic: explicit cache, 5-minute default lifetime (1 hour at a higher write price), reads at 0.1× input and writes at 1.25× input. | World description, KB `kb-cache` |
| Prompt caching prices B | OpenAI-style providers: automatic prefix cache, no write charge. | World description, KB `kb-cache` |
| Sim Hours software library | `software/model-router@1.0.0`, `llm-provider@1.0.0`, `task-runner@1.0.0`, `usage-meter@1.0.0` and `feature-flag-service@1.0.0` fault hooks, read with `component_get` on 9 Dec. | All three sealed halves |

## Full references

- **Pi 1.8.0.** `@earendil-works/pi-coding-agent@1.8.0` (github.com/earendil-works/pi), read inside our pinned image `trp2-pi:1.8.0` on 9 Dec 2026:
  - `docs/compaction.md` lines 23, 32–35, 425–459
  - `docs/settings.md` line 77
  - `docs/virtual-models.md` (the routing section: "Switching models between turns is allowed but loses the prompt cache")
  - bundled `pi-ai`:
    - `types.d.ts`: cost line items vs `total` and `totalFromProvider`
    - `utils/openrouter-cost.js` (`applyOpenRouterReportedCost`); the same function is in `pi-ai/src/utils/openrouter-cost.ts` in the repo
    - `models.js` (`calculateCost`); `pi-ai/src/models.ts` in the repo
    - `providers/data/openrouter.json`: catalog prices, including the Kimi K2.7 Code entry and `meta/muse-ember` with cacheWrite 0
  - `dist/core/model-resolver.js` (`buildFallbackModel`, `defaultModelPerProvider`)
- **Observed run.** `evidence/2026-12-09-ember11-free-bugfix.jsonl` is the raw Pi session log. `evidence/2026-12-09-openrouter-cost-provenance.md` explains it line by line against the files above.
- **OpenRouter.** `GET https://openrouter.ai/api/v1/models`, read 9 Dec 2026, for list prices and `input_cache_write`.
- **Anthropic prompt caching documentation**, which gives the cache lifetime and the read and write multipliers.
- **OpenAI prompt caching documentation**, which describes the automatic prefix cache with no write charge.

## Where the world simplifies

- **Scenario 3 plants `usage_fields_renamed`.** It is a simplification. What we observed is two fields with different provenance: line items priced from Pi's catalog, and a total billed by the provider. It was not one field renamed by a provider. The planted fault keeps the part an incident responder has to learn: a reader of the wrong usage field prices the cache wrongly, while the bill is right. Every receipt in the scenario names which number it reports.
- **Pi doesn't make up prices.** Line items for an unknown model id use the documented fallback, the OpenRouter default model's catalog entry (Kimi K2.7 Code). For the free variant, the provider-billed total is genuinely 0.
- **Composed components have no grader checks or action effects.** The Sim Hours scenario catalog (version 1) defines none for composed components, and admission requires a fix check. World v1.0.3 therefore adds one small pipeline of built-in units per incident, each carrying the part of the incident that a responder can fix:
  - **Scenario 1:** the plugin's retry queue, the economy-tier dispatcher, a payments-floor gate on it, and the plugin release.
    - Fault: `gate-bypassed-by-mislabelled-source`, written by the r1.4 release.
    - Fix: roll back the release. Check: `gate_holds`.
  - **Scenario 2:** the Pi fleet settings worker and its auto-compaction sweep.
    - Fault: `job-overlap-without-lock`.
    - Fix: roll back the 10:20 settings push. Check: `jobs_not_overlapping`.
  - **Scenario 3:** OpenRouter's usage export and the cost meter's ingest.
    - Fault: a schema-v2 rename of the cached-tokens field, with the reader pinned to v1 (`renamed-field-read-as-default`).
    - Fix: update the reader to v2. Check: `reader_schema_current`.

  Each scenario names both layers (the composed component's fault hook and the unit's mechanism) as acceptable root causes. Actions with no unit to act on (/route off, the routing flag, policy edits, provider tickets) record a dated note on the tooling runbook (`kb.flag_doc`). They are graded by their ids, as oracle or unsafe moves.
- **Scenario 2's compaction.** The simulated fault (`prompt_prefix_changed`) drops the cached share of every prompt at once. In real Pi only the history after a compaction is uncached, and the system prompt stays cached.
- **Scenario 1's retry.** The real plugin (to be built for the final) would see a 429 inside Pi's retry flow. The simulated router retries one tier down by itself.
