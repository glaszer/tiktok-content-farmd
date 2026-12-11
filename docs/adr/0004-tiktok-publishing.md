# ADR 0004: Official TikTok Publishing and Human Approval

- Status: Accepted for MVP
- Date: 2026-12-11

## Decision

- Use the official TikTok Content Posting API only.
- Start with upload-to-draft flow and human approval.
- Keep Direct Post behind a disabled feature flag until the app has the necessary configuration, `video.publish` approval, creator authorization, and applicable audit.
- Send AI-generated disclosure metadata when required.
- Treat uncertain publish outcomes as `publish_unknown`; reconcile before any retry.
- Never use browser automation, engagement manipulation, or account creation automation.

## Consequences

- Publication flow is independently testable with mocks.
- TikTok app registration and audit are manual platform prerequisites.
- The MVP can still produce and prepare videos even before Direct Post approval.
