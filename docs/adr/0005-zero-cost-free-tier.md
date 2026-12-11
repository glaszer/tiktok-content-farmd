# ADR 0005: Zero-Recurring-Cost Free-Tier Architecture

- Status: Accepted for the current user budget
- Date: 2026-12-11

## Context

The user requires free options and a hard $0 recurring budget. The earlier Supabase Pro + Modal proposal conflicts with this requirement.

## Decision

- Cloudflare Workers Free for lightweight control-plane requests and Cron triggers.
- D1 Free for application state and transactional outbox.
- Cloudflare Queues Free for small asynchronous messages.
- Cloudflare R2 Free allowance for media objects.
- Cloudflare Pages for static admin UI.
- Workers AI only within the 10,000-Neurons/day free allowance and only for model IDs not requiring paid billing.
- GitHub Actions private repository included compute allowance for batch CPU rendering; no extra compute once allowance is exhausted.
- HyperFrames + FFmpeg for composition and rendering.
- Gemini API Free Tier may be used for small text tasks only after reviewing data-use terms and rate limits.
- triklz27 remains optional; its current key allowance is exhausted, and placing the same key in a different file does not reset allowance.

## Constraints

- Workers Free: 100,000 requests/day and 10 ms CPU per invocation.
- Queues Free: 10,000 operations/day, 24-hour message retention.
- D1 Free: 5 million row reads/day and 100,000 row writes/day.
- R2 Free: 10 GB-month, 1 million Class A ops/month, 10 million Class B ops/month, free egress.
- GitHub Free currently includes $12/month of compute usage for private repos, approximately 2,000 standard Linux runner minutes at the current standard Linux rate; public repos use standard runners free but expose the source.
- Workers AI free allocation: 10,000 Neurons/day. Some models require a paid billing method and must be excluded.

## Consequences

- The control plane can remain available in Cloudflare's free tier, but it is not an unlimited compute platform.
- Batch renders can be delayed by GitHub Actions scheduling and limited by the monthly allowance.
- No perpetual free high-quality text-to-video API is assumed.
- The initial original-video strategy uses generated still images, motion design, parallax, subtitles, sound design and story editing.
- When any free allowance is exhausted, work pauses; automatic paid fallback is prohibited.
- This design is suitable for MVP and small experiments, not guaranteed high-volume production or an uptime SLA.

## Supersedes

ADR 0001's Supabase Pro + Modal default proposal. The earlier PostgreSQL migration remains only as an optional future alternative and must not be used by the current $0 deployment.
