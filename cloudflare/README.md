# Cloudflare free-tier stack

This is the selected $0 recurring-cost architecture:

- Workers Free: lightweight API, webhooks, auth gate, dispatch.
- D1: task state, metadata, idempotency, transactional outbox.
- Queues Free: small async task messages.
- Cron Triggers: periodic research/dispatch/sync.
- R2: media object storage within the free allowance.
- Pages: static admin UI.
- Workers AI: use only models available in the daily free Neurons allowance.

Heavy MP4 rendering must not run inside a Free Worker (10 ms CPU limit). Use the private GitHub Actions runner allowance for short, low-volume CPU rendering jobs and upload finished assets to R2. The render queue is best-effort batch processing, not a low-latency service or SLA.

## Migration

`migrations/0001_initial.sql` is the D1 version of the core task/media schema. It supersedes the earlier optional PostgreSQL prototype under `supabase/` for the current $0 plan.

## Local development

From the repository root:

```powershell
npm install
npm run d1:local
npm run dev
```

The ignored `.dev.vars` file contains a local-only development admin token. The sample is `.dev.vars.example`. Do not expose the local Worker publicly with that sample token.

Smoke test:

```powershell
curl.exe http://127.0.0.1:8787/health

curl.exe -X POST http://127.0.0.1:8787/api/tasks `
  -H "Authorization: Bearer local-development-token-change-me" `
  -H "Content-Type: application/json" `
  -H "Idempotency-Key: local.ping.0001" `
  -d '{"type":"system.ping","niche":"animals","payload":{"source":"local-test"}}'
```

Only `system.ping` is enabled in the first infrastructure slice. Product task types are rejected until their real handlers and cost/safety gates have been implemented.

## Cloud resources (not provisioned yet)

Before remote deployment, authenticate with Wrangler, create the D1 database and both queues, then copy the returned D1 database ID into `wrangler.jsonc`:

```powershell
npx wrangler login
npx wrangler d1 create tiktok-content-farm
npx wrangler queues create tcf-tasks
npx wrangler queues create tcf-tasks-dlq
```

The D1 create command prints the database UUID. Replace the placeholder `database_id` in `cloudflare/wrangler.jsonc` before local or remote use. The two named Queues must exist; the configured DLQ consumer records exhausted tasks as failed.

Apply the remote migration only after confirming the correct Cloudflare account and database:

```powershell
npx wrangler d1 migrations apply tiktok-content-farm --remote --config cloudflare/wrangler.jsonc
```

Set the production admin token as an encrypted Worker Secret:

```powershell
npx wrangler secret put ADMIN_TOKEN --config cloudflare/wrangler.jsonc
```

Remote resources are intentionally not created automatically. Verify the dashboard displays the Free plan and do not enable billing/overage. R2 remains an optional resource until it is activated on the account; the current code does not require R2 for the smoke-task endpoint.

## On-demand HyperFrames render

`.github/workflows/render-demo.yml` is a manual-only GitHub Actions workflow. It validates the existing 10-second animal demo, renders one MP4 on a single low-memory worker, uploads the file directly to the private R2 bucket with Wrangler (not through the Worker 10 MiB request-body endpoint), then registers the R2 object in D1 through the protected `POST /api/media/register-render` endpoint. The endpoint verifies object existence, `video/mp4` metadata, size (maximum 512 MiB), key namespace and idempotency before creating the `media_assets` row. It does not publish to TikTok.

Before enabling the workflow, configure these repository Actions secrets:

- `CLOUDFLARE_ACCOUNT_ID` — the dedicated Cloudflare account ID.
- `CLOUDFLARE_API_TOKEN` — scoped to this account with R2 object read/write access to the project bucket; no Workers, D1, DNS or billing permissions are needed for this workflow.
- `TCF_WORKER_URL` — base URL of the deployed TikTok Content Farm Worker.
- `TCF_ADMIN_TOKEN` — the same value configured as the Worker `ADMIN_TOKEN` secret.

The workflow is intentionally `workflow_dispatch` only, serialized with GitHub Actions concurrency, and has no schedule or auto-publish step. The first real run requires the D1 database, remote migrations, queues and Worker to be provisioned/deployed separately. Do not run it until those resources and secrets are configured and the free-tier limits are confirmed.

## Secrets

- Local development: root `.env` may be loaded by Wrangler when configured; do not combine `.env` and `.dev.vars` for the same Worker.
- Deployed Workers: use `npx wrangler secret put TRIKLZ_API_KEY` (and equivalent for other credentials). Never put secrets in `vars`, `wrangler.jsonc`, frontend code, or D1.
- Keep the API key only in the backend Worker/worker environment that needs it.

## Quotas are hard stops

When a free quota is exhausted, defer the task until the next reset. Never upgrade, add paid usage, or switch to a paid model automatically.
