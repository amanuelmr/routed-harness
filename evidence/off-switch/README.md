# Off switch, tested 11 Dec 2026 (Pi 1.8.0 in Docker, policy 1.2.0)

Two ways to turn routing off. Both pin the session to `pinned_model` (strong) from the policy.

| How | Trace | Result |
|---|---|---|
| `/route off` typed in the session | `route-off-command.jsonl` | `control` record, `action: route-off`, pinned to Mistral Large 4 |
| `ROUTER_OFF=1` in the environment (one command, no file edit) | `router-off-env.jsonl` | the first decision fires rule `routing-off` and goes to Mistral Large 4 |

`/route on` turns it back on; `/route receipt` prints the receipt.
