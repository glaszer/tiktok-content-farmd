# Secrets: local development and Cloudflare

## Local key location

File:

`C:\Users\user\Desktop\Tgram\tiktok-content-farm\.env`

Add the key on the existing line:

```dotenv
TRIKLZ_BASE_URL=https://triklz27.ru/v1
TRIKLZ_API_KEY=paste_your_key_here
```

Replace only the value after `=`. Do not add spaces around `=`, do not paste it into `.env.example`, README, source code, D1, or chat messages.

The root `.env` is ignored by Git. It is local-only. Node.js can load it with `node --env-file=.env ...`; Wrangler can read `.env` for local Worker development when no `.dev.vars` file is selected.

## Current Chat On Steroids environment

The Chat On Steroids command process already exposes a variable named `TRIKLZ_API_KEY`. Its value was never printed or copied into this repository. The `/v1/models` request returned `api_key_token_limit_exceeded`, so moving the same key between environment variables and files cannot restore its allowance.

## Cloud deployment later

After the Cloudflare Worker has been configured, add the key as an encrypted Worker secret from the project root:

```powershell
npx wrangler secret put TRIKLZ_API_KEY
```

Wrangler prompts for the value. Do not put the secret in `wrangler.jsonc` `vars`, frontend configuration, GitHub artifacts, or D1. Only a backend Worker that requires the API should receive it.

## If the allowance is exhausted

The provider response was HTTP 402 with code `api_key_token_limit_exceeded`. The remedy is to increase the key's token allowance in the provider dashboard or use a different key with a valid allowance. This is a provider-side quota, not a local file-path problem. The project must remain on free alternatives until a genuinely free allowance is available.

## Cloudflare token permissions

Read-only checks on 2026-12-11 returned:

- `GET /user/tokens/verify`: HTTP 200, token status `active`.
- `GET /accounts/{account_id}/workers/scripts`: HTTP 200, zero Workers scripts in the account.
- `GET /accounts/{account_id}/d1/database`: HTTP 401, authentication error.
- `GET /accounts/{account_id}/r2/buckets`: HTTP 403, authentication error.

The token is valid, but the current permission set is insufficient for D1 and R2 management. A new least-privilege token (or an edited token) should be scoped to the TikTok Content Farm account only and include:

- Workers Scripts: Edit (deploy/manage Worker scripts).
- D1: Edit (create/manage the D1 database and migrations).
- Queues: Edit (create/manage queue resources).
- Workers R2 Storage: Edit (create/manage R2 buckets and objects through the Cloudflare API).
- Workers AI: Read + Edit (Workers AI REST API; model listing/inference).
- Cloudflare Pages: Edit (only if deploying the Admin UI through the Pages API).
- Account Settings: Read, User Details: Read, Memberships: Read if Wrangler/CI asks for those metadata permissions.

Do not grant Zone DNS, Billing Edit, or broad account-admin permissions for this project. The exact modern Workers role model may require Workers Editor/Admin at product scope for creating new scripts; use the narrowest role that permits the required deployment action.

Do not remove the existing token until a replacement has passed the same read-only verification.

### Verification after token replacement

The replacement token was subsequently verified:

- Token verify: HTTP 200, active.
- Workers scripts: HTTP 200, one script listed.
- D1 databases: HTTP 200, zero databases listed.
- Queues: HTTP 200, zero queues listed.
- R2 buckets: HTTP 403, error code `10042` (`NotEntitled`). The account must have R2 activated; this is separate from token permissions.

## Gemini key status

The key is present in `.env`, but a read-only `GET /v1beta/models` request timed out from the current environment. This is inconclusive: no claim is made that the key is valid or invalid. Retry from a network that can reach `generativelanguage.googleapis.com` before using it.

## GitHub Actions render workflow

The manual `.github/workflows/render-demo.yml` workflow needs four GitHub repository Actions secrets: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `TCF_WORKER_URL`, and `TCF_ADMIN_TOKEN`. Use a dedicated Cloudflare API token scoped to the project account with R2 object read/write access only; the workflow uploads MP4 files directly to the private bucket and then calls the protected Worker registration endpoint. Do not reuse a broad account token or add these values to `.env.example`, workflow YAML, source files, or artifacts. The workflow is not runnable until the remote Worker exists and its `ADMIN_TOKEN` matches `TCF_ADMIN_TOKEN`.
