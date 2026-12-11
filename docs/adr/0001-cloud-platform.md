# ADR 0001: Cloud Control Plane and On-Demand Workers

- Status: Superseded by ADR 0005 for the current $0 budget
- Date: 2026-12-11

## Context

The system must orchestrate work 24/7 without relying on the user's PC, while avoiding continuously running GPU instances and minimizing idle spend.

## Decision

- Supabase Pro: Auth, PostgreSQL, Edge Functions, pgmq queues, and Cron.
- Cloudflare R2: media object storage using its S3-compatible API.
- Modal: on-demand CPU workers and optional GPU jobs.
- Cloudflare Pages: static React/Vite admin application.
- Long-running work is never performed inside an HTTP request or database cron job.

## Consequences

- Control plane remains managed and available while compute scales down when idle.
- PostgreSQL queue state and application task state must be kept transactionally consistent.
- Modal worker dispatch must be authenticated and idempotent.
- Supabase Pro base cost is expected to start at $25/month; actual account/region availability and billing must be verified before deployment.
- R2 free allowance and Modal credits must not be assumed beyond the provider's current account terms.

## Alternatives considered

- One permanent VPS: rejected for the MVP because it creates always-on compute and operational maintenance.
- Always-on GPU VM: rejected because the workload is bursty and expensive while idle.
- Cloudflare Workers alone for rendering: rejected because headless Chrome and FFmpeg render workloads belong in container workers.
