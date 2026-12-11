# Why the Ember 1.1 calls show total $0 with priced line items (Pi 1.8.0)

Observed: evidence/2026-12-09-ember11-free-bugfix.jsonl, 5 assistant calls to
openrouter/meta/muse-ember-1.1:free. Every call: cost.total = 0, totalFromProvider = true,
while cost.input / output / cacheRead are non-zero; cacheWrite = 0 on every call.

Source, read in the trp2-pi:1.8.0 image (@earendil-works/pi-coding-agent 1.8.0, bundled pi-ai):

1. Line items are catalog prices. pi-ai `types.d.ts` documents cost line items as catalog-derived and
   `cost.total` as the provider-billed amount when the service reports one (`totalFromProvider`, OpenRouter).
   `utils/openrouter-cost.js` (applyOpenRouterReportedCost) overwrites `total` with OpenRouter's billed cost.
   On a `:free` route OpenRouter bills 0.
2. Which catalog price: Pi does not know `meta/muse-ember-1.1:free` ("Model ... not found for provider
   openrouter. Using custom model id."). `dist/core/model-resolver.js` buildFallbackModel() copies the
   provider's default model entry and only replaces id and name. `defaultModelPerProvider.openrouter` =
   `moonshotai/kimi-k2.7-code`, priced in `pi-ai/dist/providers/data/openrouter.json` at
   input 0.63, output 3.50, cacheRead 0.15, cacheWrite 0 USD per million tokens. Every line item in the
   log equals tokens x these prices (e.g. call 1: 1557 x 0.63e-6 = 0.00098091).
3. Side note: the same catalog prices `meta/muse-ember` with cacheWrite 0, while OpenRouter's
   /api/v1/models lists input_cache_write 0.125 USD/M for it (checked 2026-12-09).

Consequence: a receipt or meter that reads `total` shows $0; one that sums line items shows a cost
priced as a different model. Two fields with different provenance, not a renamed field.
