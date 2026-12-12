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

What the plugin can do about it: `plugin/src/index.ts`, `before_provider_request`, only when `ROUTER_GEMINI_SIGNATURE_PATCH=1` (off by default, because it rewrites a request outside a sub-task). For a Gemini payload
only, every `functionCall` part in a `model` turn without a `thoughtSignature` gets the placeholder. The
text, arguments and order are untouched; the patch is the same bytes on every later request, so it does
not break the prefix cache. Each patched request is logged as a `request_patch` trace record.
