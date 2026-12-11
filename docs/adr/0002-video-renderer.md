# ADR 0002: HyperFrames + FFmpeg as the Initial Renderer

- Status: Proposed for MVP
- Date: 2026-12-11

## Context

The product needs deterministic, agent-friendly rendering of short vertical videos. Automated rendering license terms and per-render fees must be accounted for.

## Decision

- Use HyperFrames as the primary composition/rendering framework.
- Use FFmpeg/FFprobe for post-processing, normalization, muxing, and final validation.
- Keep a renderer interface so Remotion or another renderer can be added later.
- Run production rendering in on-demand cloud containers; local rendering is development-only.

## Rationale

- HyperFrames is Apache-2.0 and supports HTML/CSS/JS compositions with deterministic MP4 rendering.
- Its CLI includes lint/check/validate/benchmark/render commands and requires Node 22.19+ and FFmpeg.
- Remotion's Automators company license is listed at $0.01 per successful render with a $100/month minimum. Eligible individuals and for-profit organizations with up to three employees may qualify for a Free License; confirm eligibility before using Remotion commercially.

## Consequences

- Author compositions as HTML/CSS/JS templates parameterized by validated JSON props.
- Test HyperFrames in a Linux cloud container with pinned versions, Chromium, and FFmpeg.
- Do not use the CLI's `latest` release tag in production; pin exact versions.
- Revisit Remotion if eligibility or licensing economics change.
