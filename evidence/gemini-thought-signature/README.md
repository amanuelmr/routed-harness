# Gemini 4 rejects tool calls from another model unless they carry a thought signature

Found 2026-12-11 in a Best tuning run (`a2aproject__a2a-python-472`, job `tune-best-a2a472`): the router
stepped up from Nemotron 3 Ultra (NVIDIA) to Gemini 4 Hydrogen at call 6. Gemini answered

    400 INVALID_ARGUMENT: Function call is missing a thought_signature in functionCall parts.
    This is required for tools to work correctly ...

and the task ended. Pi 1.8.0 (`pi-ai/dist/api/google-shared.js`, `resolveThoughtSignature`) forwards a
`thoughtSignature` only when the earlier message came from the same provider and model, so tool calls
made by Nemotron (or by the same Gemini model through a second provider id) reach Gemini unsigned.

Direct test, same day, `generateContent` on `gemini-4-hydrogen`, history = user text, a model
`functionCall` (bash ls), its `functionResponse`:

| functionCall thoughtSignature | Result |
|---|---|
| absent | HTTP 400, the error above |
| `"skip_thought_signature_validator"` | HTTP 200, normal answer |

Google's thinking guide (aistudio.google.com/docs/thinking, #signatures) says signatures must be resent
"exactly as they were received" and "When switching models within a session ... The backend manages
compatibility". It does not cover function calls that another model produced. The placeholder is not in
the docs we could read; it is observed behaviour.

What the plugin does about it: nothing to the request. An earlier version filled the missing signatures
with the placeholder in `before_provider_request`. That changed the main session's history as the
provider saw it, which is a rewrite outside a sub-task, so it was removed on 12 Dec. Instead the policy
marks such a model `requires_own_tool_signatures: true`, and `checkPolicy` (`plugin/src/core.ts`) refuses
to load a pool where it could be switched into mid-session. A model like this can still be used in a
session of its own, or as a sub-task, which starts from a fresh written spec with no foreign tool calls.
