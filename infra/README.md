# Infrastructure

Target $0 deployment is Cloudflare Workers + D1 + Queues + R2 + Pages, with private GitHub Actions runners for on-demand HyperFrames/FFmpeg rendering.

Provisioned: remote R2 bucket `tiktok-content-farm-media` only. Its upload/download/delete path was smoke-tested with a temporary object.

Not provisioned: remote D1 database, Queues, Worker deployment, Pages app, GitHub repository remote or Actions secrets. The Worker config still contains a placeholder D1 database ID. No production deployment has been run.

Before provisioning:

1. Confirm account availability, billing method, and EU-region options.
2. Confirm monthly budget and hard spending limits.
3. Create isolated resources dedicated to TikTok Content Farm.
4. Store credentials in the selected provider secret managers.
5. Enable only the minimum permissions required.
6. Start with development/staging resources and mock providers.

Never commit provider credentials, exported service-role keys, or OAuth tokens.

## Offline deployment preflight

Run `npm run preflight` from the repository root before preparing a cloud release. It checks the local Wrangler configuration, fail-closed AI flag, R2/Queue bindings, migration numbering, Git origin, workflow presence, and the local admin-token key name. It never prints secret values and makes no network requests or cloud changes. A non-zero exit means one or more local blockers remain; remote resource existence and GitHub secret values must still be verified separately after explicit authorization.
