# Optional Supabase prototype (not the free-tier default)

The existing PostgreSQL migration is retained only as an optional reference for a future paid Supabase deployment. It is not the selected architecture for the user's $0 budget.

## Important

- Do not provision a Supabase Pro project for the current plan.
- Do not apply this migration while following the Cloudflare D1 architecture.
- The migration has not been applied to a live or local PostgreSQL instance.
- Supabase Free has 500 MB database / 1 GB file storage and can pause after seven days of low activity; use only for experiments if desired.
- Internal tables have RLS enabled and no client-facing policies. Use trusted Edge Functions with the service role for the initial worker pipeline.
- Never expose the Supabase service-role key to the browser.

## Queue contract

`public.tcf_enqueue_task(...)` creates a `task_runs` record and a `pgmq` message in one database transaction. Repeating an `idempotency_key` returns the existing task and does not enqueue a second message.

The worker lease, message acknowledgement, retry/backoff, and dead-letter policies are the next implementation slice. Do not consume messages with at-most-once `pgmq.pop()` for production work; use visibility-timeout reads and an explicit acknowledgement/archive after a terminal state.
