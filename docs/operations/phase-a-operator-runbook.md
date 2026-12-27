# Phase A operator runbook — gated items A1 / A4 / A5 / A6

> Nothing in this runbook authorises spending, a live purchase, or a
> production change by itself: every gated step needs the founder's
> explicit approval recorded before it starts. No secret values belong
> in this file, in a PR, in chat, or in evidence notes —
> names/categories only. See [`SECURITY_AUDIT.md`](../../SECURITY_AUDIT.md).
> Companion runbook: [`status-and-sentry-phase-a.md`](./status-and-sentry-phase-a.md)
> (Sentry ingestion proof + Instatus/status verification).

## Ground truth (do not drift from this)

- **Billing is Polar-only.** Sandbox checkout is proven; **live Polar is
  unproven** until A1 below completes with a real purchase **and** refund.
  There is no live Stripe rail to fall back to or to claim.
- **Database:** Amazon RDS `db.t4g.micro`. **Runner:** EC2.
  **Control plane:** Vercel **Hobby** (free) plan — Hobby limits and its
  non-commercial terms are a standing compliance/capacity risk, not a
  detail to hide.
- Related docs: [`status-and-sentry-phase-a.md`](./status-and-sentry-phase-a.md),
  [`polar-sandbox-billing.md`](./polar-sandbox-billing.md),
  [`polar-credits.md`](./polar-credits.md),
  [`aws-free-tier-audit.md`](./aws-free-tier-audit.md),
  [`aws-implementation.md`](./aws-implementation.md),
  [`../vercel-env-checklist.md`](../vercel-env-checklist.md) (env **names**
  only), [`../../ROADMAP.md`](../../ROADMAP.md) Phase A,
  [`../../SECURITY_AUDIT.md`](../../SECURITY_AUDIT.md).

## Rules for every gated item

1. One change at a time; record start time (PKT + UTC), operator, approver.
2. Capture evidence as you go (screenshots/exports with secrets redacted,
   order/event IDs, timestamps) — never reconstruct it afterwards.
3. Every step has a verification and a rollback. If verification fails,
   stop and roll back; do not "push through" a billing or database gate.
4. Env-var changes in Vercel only take effect on a **new deployment**;
   always redeploy and verify the deployed commit SHA before testing.
5. `POLAR_ENV` caution: code treats anything other than `sandbox` as
   `production` (`getPolarEnvironment()` in `src/lib/billing/polar.ts`).
   An unset/typo'd value is therefore **live**, not safe. Set it explicitly.

---

## A1 — Live Polar enablement (founder-gated, real money)

**Goal:** prove one real purchase and one real refund end-to-end in
production, then decide go/no-go for opening live billing to users.
**Precondition:** explicit founder approval naming the maximum amount
(smallest credit pack) and the card to use. Without it, do not start.

### A1.1 Pre-flight (no changes yet)

- [ ] Confirm sandbox proof is still green (checkout → `order.paid`
      webhook → credits granted exactly once) per
      [`polar-sandbox-billing.md`](./polar-sandbox-billing.md).
- [ ] Confirm current production env **names** match
      [`../vercel-env-checklist.md`](../vercel-env-checklist.md); note
      current `POLAR_ENV` value category (sandbox/production/unset).
- [ ] Confirm credit-pack catalogue in [`polar-credits.md`](./polar-credits.md)
      ($10 / $25 / $100 packs) is the pricing the founder wants live.
- [ ] Decide the test account (founder-owned Syncbay account) and record
      its pre-test credit balance.
- [ ] Rollback plan ready: revert env to sandbox values + redeploy
      (A1.6). Keep the previous (sandbox) values in the password manager,
      not in chat/PRs.

### A1.2 Polar production organisation

- [ ] In Polar (production, **not** sandbox): confirm organisation exists,
      payout/bank details and tax/identity verification are complete —
      Polar may hold payouts until verified. **Stop** if verification is
      pending; a purchase that cannot pay out is not a proof.
- [ ] Create the three one-time credit products mirroring sandbox
      ($10 / $25 / $100; credit amounts per `polar-credits.md`), private/
      unlisted if that matches sandbox setup. Record product **IDs**
      (IDs are identifiers, not secrets — still keep them out of public
      copy; they belong in env config only).
- [ ] Create a production access token scoped as narrowly as Polar
      allows. Store it directly in Vercel env + password manager; never
      paste it into chat, a PR, or this runbook.
- [ ] **Stop conditions:** org verification incomplete; product prices/
      credits differ from `polar-credits.md`; token scope broader than
      needed with no narrower option (escalate to founder).

### A1.3 Webhook

- [ ] Create production webhook endpoint
      `https://syncbay.app/api/webhooks/polar` subscribed to
      `order.paid` (plus any refund/order events the handler already
      supports — confirm against the handler code, do not invent events).
- [ ] Copy the signing secret straight into Vercel as
      `POLAR_WEBHOOK_SECRET` (production scope). Sandbox and production
      secrets differ; mixing them fails signature verification.
- [ ] Verify: Polar webhook delivery log shows the endpoint reachable;
      a test/ping delivery (if Polar offers one) returns 2xx. A 401/400
      means secret/env mismatch — stop, fix, re-test before any purchase.

### A1.4 Flip production env (single change window)

- [ ] Set in Vercel **Production** scope only: `POLAR_ENV=production`,
      production access token, production product IDs
      (`POLAR_PRODUCT_ID_CREDITS_*`), production `POLAR_WEBHOOK_SECRET`.
      Products, token and webhook secret must **all** belong to the
      production environment — a mixed set is the classic failure.
- [ ] Redeploy production; verify deployed SHA == intended `main` SHA
      and the site loads, login works, billing page shows live packs.
- [ ] Verify no sandbox identifiers remain in production env (names
      checklist diff, values eyeballed only in the Vercel UI).
- [ ] **Stop/rollback** if deploy fails, billing page errors, or checkout
      session creation fails: go to A1.6.

### A1.5 Real purchase + refund proof

- [ ] Founder (or operator with founder present) buys the **smallest**
      pack with a real card on the test account.
- [ ] Verify in order, recording timestamps + IDs:
  - [ ] Polar order shows paid; amount/currency correct.
  - [ ] Webhook delivery `order.paid` → 2xx, exactly one successful
        delivery processed (retries must not double-grant).
  - [ ] Syncbay credit balance increased by exactly the pack amount,
        once; ledger/billing history shows the grant.
  - [ ] Confirmation email/receipt received.
- [ ] Refund the order in Polar (full refund).
- [ ] Verify refund behaviour honestly: Polar refund status, any webhook
      received, and what Syncbay does with granted credits (revoked,
      left, or manual adjustment). **Whatever it does is the finding** —
      if credits are not revoked, record it as a known gap and a
      pre-launch decision for the founder; do not claim refund handling
      that does not exist.
- [ ] **Stop conditions:** double credit grant, webhook signature
      failures, amount mismatch, credits granted without payment, or
      refund not reaching the card within Polar's stated window.
      Any of these = no-go for public live billing until fixed + re-proven.

### A1.6 Rollback

1. Set `POLAR_ENV=sandbox` and restore sandbox token/product IDs/webhook
   secret in Vercel Production (from password manager).
2. Redeploy; verify billing page/checkout behaves as sandbox again.
3. Disable/archive the production webhook in Polar if rolling back for
   more than a short window, so live events cannot hit a sandbox config.
4. Announce rollback + reason in the evidence note; keep the Polar
   production org/products intact for the next attempt.

### A1.7 Evidence to record (then tick ROADMAP A1)

Date/time, approver, deployed SHA, product IDs used, order ID, amount,
webhook delivery IDs + status codes, before/after credit balance,
refund ID + credit outcome, screenshots (redacted). Only with purchase
**and** refund evidence may copy/docs say live billing is proven;
until then every surface must keep saying sandbox-proven/live-unproven.

---

## A4 — Vercel Function Storage recheck (~7.4 GB)

**Goal:** confirm whether Function Storage is still ~7.4 GB after
retention cleanup, and escalate before it becomes a Hobby-plan problem.

- [ ] Where: Vercel dashboard → team **SYNCBAY** → Usage (and the
      `syncbay` project → Usage/Observability if shown there). Record
      Function Storage figure, period, and plan limits shown; screenshot.
- [ ] Threshold: **~7.4 GB is the escalation line** from ROADMAP Phase A.
      At/above it after cleanup, or trending up week-on-week, escalate
      to the founder the same day — do not wait for a hard limit/block.
- [ ] Retention cleanup first: identify what is retained (old
      deployments/functions), apply/confirm deployment retention settings,
      delete stale preview deployments that are safe to remove. Never
      delete the current production deployment or the last known-good
      rollback deployment.
- [ ] Re-check after cleanup has had time to take effect (next day if
      the dashboard lags); record before/after figures + dates.
- [ ] Escalation options to put to the founder (decision, not unilateral
      action): shorter retention, fewer preview deployments, moving
      heavy work off Vercel functions to the EC2 runner, or upgrading
      from Hobby (spending + commercial-use compliance — founder call).
- [ ] Rollback: retention changes are reversible in settings; deleted
      deployments are **not** — hence the keep-production/rollback rule.
- [ ] Evidence: dated figures, cleanup actions, decision. Tick ROADMAP
      A4 only when the post-cleanup figure is recorded and either below
      threshold or an escalation decision is made.

## A5 — RDS security-group tightening (5432)

**Honest problem statement:** the Vercel-hosted control plane connects to
RDS `db.t4g.micro` over the network, and Vercel functions egress from
**dynamic, shared IP ranges** — there is no small static IP list to
allowlist on Hobby. That is presumably why 5432 ingress is broad today.
Tightening naively **will lock production out of its database.** Treat
this as an architecture decision, not a checkbox.

### Options (founder decides; costs vs free tier stated plainly)

| Option | Security | Cost / tier impact |
|---|---|---|
| Keep restricted-as-possible SG + strong DB credentials + TLS required | Weakest network layer; relies on auth/TLS | Free; status quo |
| Allowlist Vercel egress ranges if/when plan supports static IPs (Vercel Secure Compute / static egress is a paid-plan feature) | Good | Paid Vercel plan; founder spending decision |
| RDS Proxy / private networking (VPC peering, PrivateLink-style paths) | Good, but Vercel still needs a network path in; proxy alone does not fix dynamic egress | RDS Proxy is **not** free-tier; ongoing hourly cost |
| Move DB access behind the EC2 runner / an in-VPC API so only that host connects to RDS | Strong; SG allows only runner SG | Uses existing EC2; engineering work + latency/availability trade-off |
| Migrate DB to a provider with serverless-friendly access control | Varies | Migration effort; abandons RDS free-tier position |

### Test plan (whichever option is chosen)

- [ ] Snapshot/backup RDS before any SG change; note current SG rules
      verbatim (screenshot/export) as the rollback.
- [ ] Change **one** rule at a time in a low-traffic window with founder
      aware; never remove the last working ingress path first.
- [ ] Verify immediately: production site loads, login + a DB-backed
      page/API succeeds, runner still connects, no connection errors in
      Vercel/AWS logs for at least 30 minutes.
- [ ] Rollback: restore the exported SG rules exactly; verify DB-backed
      pages recover; record what broke.
- [ ] **Never** test by locking out prod during a billing change (A1)
      or without the rollback rules in hand.
- [ ] Evidence: before/after rules (no credentials), option chosen +
      cost decision, verification results. Tick ROADMAP A5 only when
      broad 5432 ingress is actually removed **or** the founder records
      a deliberate accept-risk decision with a review date.

## A6 — Credential rotation + GitHub Actions OIDC + legacy secret removal

### A6.1 Rotation inventory (categories only — never values)

Rotate anything ever exposed (chat, screenshots, logs) first, then the
rest. For each: create new → deploy/update consumers → verify → revoke old.

- [ ] AWS: IAM access keys (incl. any key ever shown in a screenshot —
      deactivate first, ask questions later), root password/MFA status,
      runner/EC2 credentials, RDS master/app DB passwords.
- [ ] Polar: access tokens + webhook signing secrets (sandbox and,
      after A1, production).
- [ ] Vercel: account tokens, env secrets (DB URL, auth/session secrets,
      encryption keys — note: rotating encryption keys needs a
      re-encryption plan for stored secrets; fail-closed behaviour in
      production means a missing key breaks writes by design).
- [ ] GitHub: PATs, Actions secrets (see OIDC below), webhook secrets.
- [ ] Third parties: Sentry DSN (low sensitivity, still inventory it),
      email/Zoho, Cloudflare/storage keys, any API keys in env checklist.
- [ ] App-level: runner shared secrets, API tokens issued to users
      (revocation path, not bulk rotation, unless compromised).
- [ ] Evidence: category, date rotated, consumers updated, old credential
      revoked (Y/N). No values, no partial values, no screenshots of values.

### A6.2 GitHub Actions → AWS OIDC migration plan

Current state: OIDC definitions already exist in-repo
(`deploy/aws/github-oidc.json` + parameters example; trust scoped to
`repo:<owner>/<repo>:environment:aws-production`, described as granting
neither infrastructure provisioning nor secret reads), and CDK infra
lives in `infra/`. Workflows present include `ci.yml`, `cdk-diff.yml`,
`db-migrate.yml`, `deploy-production.yml`, `runner-image.yml`,
`syncbay-deploy.yml`, `security-scan.yml`, `pr-preview.yml`,
`e2e-tests.yml`, `ci-runner.yml`, `amplify-build.yml`, `release.yml`,
`release-announce.yml` — audit each for long-lived AWS keys before
migrating; CI-only workflows need no AWS role at all.

Plan:

1. **Roles, least privilege, one per job class** (e.g. deploy, db-migrate,
   runner-image, cdk-diff read-only). No single god-role.
2. **Trust policy shape:** OIDC provider
   `token.actions.githubusercontent.com`, audience `sts.amazonaws.com`,
   subject pinned to this repo + environment (and branch where the job
   allows), e.g.
   `repo:H410M-H/syncbay:environment:aws-production` — include immutable
   owner/repo IDs if the account has them enabled, per the existing
   template. No wildcard repo subjects.
3. **Workflow changes:** add `permissions: id-token: write` (plus minimal
   `contents: read`), use `aws-actions/configure-aws-credentials` with
   `role-to-assume`, remove static key env/secrets from that workflow.
   **Blocker:** pushing `.github/workflows/*` changes requires a token/
   app with **workflows permission**; the current GitHub connector may
   not have it — if a push is rejected for that reason, the founder must
   grant it or apply the workflow diff manually. Do not work around it
   by weakening branch protection.
4. **Test:** run the migrated workflow on a branch/PR (or
   `workflow_dispatch` in a non-production environment first); verify
   it assumes the role, does its job, and fails closed with a wrong
   subject. Then merge.
5. **Legacy secret removal:** only after the OIDC path is proven in
   production for that workflow: delete the GitHub Actions secrets,
   deactivate then delete the IAM access keys, verify the next scheduled/
   push run still passes, and record dates. Rollback before deletion =
   re-add secrets; after IAM key deletion there is no rollback, which is
   why deletion is last.
6. Tick ROADMAP A6 only when rotation evidence exists, workflows run on
   OIDC, and legacy secrets/keys are verifiably gone.

## Sentry ingestion proof (Phase A note)

Sentry SDK is merged (PR #69), the DSN is wired in Vercel, a guarded
test trigger landed in PR #83 (`POST /api/internal/sentry-test`,
SUPER_ADMIN session or cron-secret bearer only), and PR #85 added a
super-admin "send test event" button in the staff console
(Overview → Diagnostics) that shows the returned event ID. **Ingestion
is still not proven** until an event is confirmed in Sentry. Follow
[`status-and-sentry-phase-a.md`](./status-and-sentry-phase-a.md): trigger
one guarded test error, confirm it appears in Sentry with scrubbing
intact (no secrets/PII in the event), record the event ID + date, then
tick the ingestion checkbox. Until then, do not claim error tracking
is verified end-to-end.

## Founder blockers summary

1. **A1:** explicit approval + real card + Polar org verification/payout
   readiness; refund-credit behaviour decision if credits aren't revoked.
2. **A4:** Hobby-plan decision if storage stays ≥ ~7.4 GB (retention vs
   upgrade vs move work to EC2).
3. **A5:** architecture/cost decision — dynamic Vercel egress means no
   free static-IP allowlist; paid networking or in-VPC access path.
4. **A6:** workflows-permission grant if the connector cannot push
   `.github/workflows/*`; confirmation that any exposed AWS key has been
   deactivated; approval for each rotation window.
