# Syncbay docs

Start here. [`../ROADMAP.md`](../ROADMAP.md) is the single roadmap (current
state, phases, modules); [`../PROJECT.md`](../PROJECT.md) is the architecture;
[`../CLAUDE.md`](../CLAUDE.md) is the agent/developer guide.

## Strategy
- [`strategy/native-services.md`](./strategy/native-services.md) — Syncbay-native
  Pulse/Errors/Logs/Cache/Workflows/Status: vendor research, design, pricing, PR roadmap (N0–N7)
- [`strategy/competitor-analysis.md`](./strategy/competitor-analysis.md) — PaaS competitors, honest pricing audit, wedge
- [`strategy/funding-and-marketing.md`](./strategy/funding-and-marketing.md) — credits/revenue/pre-seed, channels, guardrails

## Operations
- [`vercel-env-checklist.md`](./vercel-env-checklist.md) — production env names + exact non-secret values (names only, never values)
- [`operations/status-and-sentry-phase-a.md`](./operations/status-and-sentry-phase-a.md) — Phase A: Sentry ingestion proof (guarded trigger) + Instatus/status verification runbook
- [`operations/phase-a-operator-runbook.md`](./operations/phase-a-operator-runbook.md) — Phase A gated items A1/A4/A5/A6: live Polar proof, Vercel storage, RDS security group, credential rotation + OIDC
- [`operations/polar-sandbox-billing.md`](./operations/polar-sandbox-billing.md) — Polar sandbox proof + live-readiness gate
- [`operations/polar-plan-subscriptions.md`](./operations/polar-plan-subscriptions.md) — Polar plan catalogue, webhooks, dunning, staff billing, live checklist
- [`operations/aws-free-tier.md`](./operations/aws-free-tier.md) — AWS free-tier architecture: EventBridge/Lambda dunning, SQS DLQ, SSM, CloudWatch/SNS/Budgets, S3 lifecycle, SES, traps to avoid
- [`operations/polar-credits.md`](./operations/polar-credits.md) — credit-pack checkout configuration
- [`operations/build-performance.md`](./operations/build-performance.md) — build speed
- [`operations/aws-free-tier-audit.md`](./operations/aws-free-tier-audit.md) — AWS free-tier audit; `SyncbayFreeGuardrails` deployed 2026-12-27 (PRs #76/#78)
- [`operations/aws-implementation.md`](./operations/aws-implementation.md) — AWS free-tier CDK stack (`SyncbayFreeTier` merged, not deployed; reconcile first)
- [`operations/runner-ha-plan.md`](./operations/runner-ha-plan.md) — multi-runner HA plan (Phase H)
- [`operations/aws-migration.md`](./operations/aws-migration.md) — **history** (Dec 14–18 Amplify/Aurora era, superseded)

## Integrations / product / marketing
- [`integrations/github-actions.md`](./integrations/github-actions.md) — customer GitHub Actions deploy trigger
- [`prd/Syncbay_PRD_v1_5.md`](./prd/Syncbay_PRD_v1_5.md) — PRD v1.6 product requirements incl. native services Appendix E (check ROADMAP for current state)
- [`marketing/launch-content-drafts.md`](./marketing/launch-content-drafts.md) — launch drafts
- [`migration-importers.md`](./migration-importers.md) — .env / Compose / Railway / Render / Heroku import plan previews (parser only, no provisioning)

## Standing rules
Free Vercel/AWS only (no paid resource without explicit approval) · Polar only
for billing (Stripe dormant/hidden) · never change the 3D background · no
cheapest claim without evidence · secrets only via Vercel/AWS secure env entry,
never in docs, chat or commits · update docs/ROADMAP/PRD/README after each work ends ·
request path is Vercel DNS/edge proxy → EC2 runner; Cloudflare = R2/tunnel only where configured.
