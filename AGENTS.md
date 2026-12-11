# Instructions for Coding Agents

## Project boundaries

- This repository is a new, standalone TikTok Content Farm project.
- Never read, modify, import, deploy, or reuse secrets from AiSlopia or other user projects unless the user explicitly authorizes a specific action.
- Keep all work inside this repository unless an external service is explicitly required.
- Do not overwrite existing user files. Inspect before changing.

## Product constraints

- Two separate editorial niches: `girls` (fictional adults only) and `animals`.
- Cloud-first, 24/7 control plane on free tiers. Heavy CPU/GPU work must run in on-demand batch workers.
- No dependency on the user's home PC being online.
- No mandatory always-on GPU instance.
- triklz27 is the preferred LLM gateway, but capabilities and model IDs must be discovered from actual API responses; never infer image/video support from a text model.
- All external providers must be replaceable through adapters.
- HyperFrames + FFmpeg is the default renderer candidate. Remotion is optional and requires a license eligibility/cost check before production use.
- TikTok publishing must use approved official APIs. No browser automation, fake engagement, auto-following, auto-liking, or auto-commenting.

## Safety and money controls

- User target budget is exactly $0 recurring spend. All paid providers and over-quota usage are disabled by default in development and CI.
- Never make a real generation, upload, publication, subscription, deployment, or other paid action without explicit authorization for that operation.
- Enforce budget reservation before every paid call.
- Unknown provider pricing must fail closed; never treat it as free.
- Do not log API keys, OAuth tokens, signed URLs, or full authorization headers.
- An unknown TikTok publish outcome must enter `publish_unknown`; do not retry until reconciled.
- Never generate sexualized minors, deceptive real-person likenesses, or animal cruelty content.
- Realistic AI-generated content must carry the appropriate disclosure metadata/label.

## Engineering rules

- Cloudflare D1 is the default source of truth for task and publication states. Supabase/PostgreSQL is optional only if the user later accepts a paid plan.
- Store large assets in object storage; store only metadata and references in PostgreSQL.
- Use durable queue semantics, leases, idempotency keys, bounded retries, and dead-letter handling.
- Workers must be stateless and recoverable.
- Use migrations for schema changes. Never edit production schema manually.
- Use structured logs with correlation IDs and sanitized error details.
- Add tests for every state transition and every external side-effect boundary.
- Prefer TypeScript for application and provider contracts; use Python only where the selected worker platform requires it.
- Pin production dependencies and container images. Avoid `latest` tags in deployed workloads.
- Keep architecture decisions in `docs/adr/`.

## Workflow

1. Inspect the repository and current Git status.
2. Read relevant docs and code before changing anything.
3. Implement the smallest complete vertical slice.
4. Run relevant tests, lint, type checks, and build.
5. Report exact changed files, commands, results, blockers, and manual setup required.
6. Never claim a test, deployment, API capability, or publication succeeded without evidence.
