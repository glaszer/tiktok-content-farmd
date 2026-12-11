# ADR 0003: Capability-Based AI Provider Routing

- Status: Proposed for MVP
- Date: 2026-12-11

## Context

The initial discovery attempt returned `api_key_token_limit_exceeded`. A later read-only check on 2026-12-11 returned HTTP 200 and 46 model IDs, including capability metadata for selected models. No chat completion was sent and no provider pricing was present in the observed model records.

## Decision

- Implement provider adapters behind capability-based contracts.
- Use triklz27 for text/vision only after model discovery and an explicit request budget are configured.
- Do not infer image generation, video generation, TTS, or audio capabilities from a model name or from generic OpenAI compatibility.
- Keep image/video/TTS providers independent and replaceable.
- Keep `mock` as the default provider mode in local development and CI.
- Reject paid tasks if pricing is unknown, paid usage is not explicitly enabled, or budget cannot be reserved.

## Consequences

- Model IDs and advertised capabilities are now discoverable; these fields do not prove generation health or provide absolute pricing.
- The `deepseek-v4.1-flash-1017` record advertises a lower relative multiplier than the sampled Haiku/Sonnet entries, but no USD price was returned.
- A bounded Chat Completions adapter exists with no automatic retries, a mandatory caller-supplied usage reservation, and inference disabled by default.
- Provider inference remains untested and must remain gated until the user's available allowance and effective price are known.
