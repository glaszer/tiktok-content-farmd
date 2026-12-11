# ADR 0006: Durable D1 AI Budget Reservations

- Status: Accepted for the MVP implementation
- Date: 2026-12-11

## Context

Workers AI FLUX.1 Schnell is available in the account model catalog, but its unit cost varies with 512×512 tile count and diffusion steps. A process-local counter is unsafe for concurrent Cloudflare Worker invocations and would reset on restart.

## Decision

- Store daily project budgets and individual generation reservations in Cloudflare D1.
- Use UTC calendar dates to align the ledger with the Workers AI daily quota reset.
- Enforce a hard project limit of 2,500 reserved Neurons/day; clamp any configured value to that limit.
- Reserve 120 Neurons per image as a padded planning allowance, not a fixed provider price. Recalibrate from actual usage before raising the budget.
- Insert each reservation and increment the daily counter in one transactional D1 batch. Use unique idempotency keys so retries cannot reserve twice.
- Unknown provider outcomes retain their reservation. Release is permitted only after confirming that inference did not run.
- Keep generation disabled by default and do not configure paid fallback.

## Consequences

- Multiple Worker instances share one durable reservation counter and cannot independently oversubscribe the project cap.
- The ledger is an internal safety budget, not a guarantee of Cloudflare account-level spend. The account's own free allocation is shared with other Workers AI usage.
- The reservation amount is conservative but is not a billing quote; FLUX usage depends on tile count and steps.
- The migration has been applied locally only. A production D1 database and remote migration remain pending.
