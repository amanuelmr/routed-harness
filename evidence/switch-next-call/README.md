# Does a model change made during an agent run take effect at the next LLM call?

Yes, in Pi 1.8.0. Tested 2026-12-11 in the `trp2-pi:1.8.0` container (`sandbox/Dockerfile`).

Test: `tests/switch/set-model-mid-run.ts` calls `pi.setModel()` inside `turn_end` of the first turn,
switching from `nvidia/nemotron-3-ultra-550b-a55b` to `nvidia/nemotron-3.5-lightning-30b-a3b`.
The task needs several tool turns. Command:

    echo "Run three separate bash commands ..." | pi -e tests/switch/set-model-mid-run.ts --print --mode json \
      --no-session --provider nvidia --model nvidia/nemotron-3-ultra-550b-a55b

Result (`2026-12-11-setmodel-mid-run.log`): call 1 answered by Ultra; `setModel` returned true at
turn_end 0; calls 2, 3 and 4 answered by Lightning. The change applied to the very next request, inside
the same agent run.

The router does not depend on this: `router/auto` is a virtual model whose `route()` Pi calls before every
request (`docs/virtual-models.md`), so each request is dispatched to the model route() returns. The trace
records, per call, the route chosen and the model the provider reports in the assistant message.
