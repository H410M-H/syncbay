# Phase A — Sentry ingestion proof + Instatus / status verification

Status as of this runbook: **neither item is verified yet.** The Sentry SDK is
merged (PR #69) and the DSN is wired in Vercel Production + Preview (PR #80),
but no test event has been confirmed in Sentry. The Instatus page is live at
`syncbay.instatus.com`, but its health monitor target has not been verified,
and `status.syncbay.app` is undecided. This runbook is the exact operator
procedure to close both. Tick the ROADMAP boxes only with the evidence named
in "Completion criteria" — not on the basis of this document.

What the code now provides:

- `admin.sentryTestEvent` — a staff-only tRPC mutation that captures one
  tagged test exception, only when explicitly invoked (below). There is
  deliberately **no public error-trigger endpoint**.
- `GET /api/status` includes `externalStatusUrl`
  (`https://syncbay.instatus.com`), and `/status` links to that external page,
  including in its load-error state.

## 1. Sentry ingestion check

### Who can trigger it

`staffProcedure("ops.sentry_test")`: SUPER_ADMIN and ADMIN only, a written
reason (≥ 8 characters) is required, non-staff get NOT_FOUND, other staff
roles get FORBIDDEN, and every invocation writes a staff audit row
(`ops.sentry_test`, with the returned event id). The event is tagged
`syncbay_test=sentry-ingestion`, `source=admin.sentryTestEvent`, message
"Syncbay Sentry ingestion test (staff-triggered)", and passes through the
same scrubbing (`src/lib/sentry-scrub.ts`, `sendDefaultPii: false`) as real
errors. The handler flushes (`Sentry.flush(2000)`) before responding so a
serverless freeze cannot lose it, and returns
`{ eventId, dsnConfigured, flushed, triggeredAt }` — never the DSN.

### Operator steps (production)

1. Sign in to `https://www.syncbay.app` as a SUPER_ADMIN/ADMIN staff account.
2. In that tab's browser console, run exactly one invocation:

   ```js
   await fetch("/api/trpc/admin.sentryTestEvent", {
     method: "POST",
     headers: { "content-type": "application/json" },
     credentials: "same-origin",
     body: JSON.stringify({ json: { reason: "Phase A Sentry ingestion proof" } }),
   }).then((r) => r.json());
   ```

3. Record `eventId`, `dsnConfigured`, `flushed`, `triggeredAt` from the
   response (`result.data.json`).
4. In Sentry, open the `syncbay` project, environment `production`, and
   search `syncbay_test:sentry-ingestion` (or paste the event id). Confirm
   the event arrived, its timestamp matches `triggeredAt`, and it contains no
   user/email/cookie data. Then resolve/ignore that issue so it does not
   pollute triage.
5. Optionally repeat once against a Preview deployment to prove the Preview
   DSN separately; note which environment each event id came from.

### Reading the result

| Result | Meaning | Next step |
| --- | --- | --- |
| `eventId` set, `flushed: true`, event found in Sentry | Ingestion proven for that environment | Record evidence, tick ROADMAP |
| `eventId: null`, `dsnConfigured: false` | No `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN` in that environment, SDK disabled | Set the env var in Vercel (names only here; value via Vercel UI), redeploy, retry |
| `eventId: null`, `dsnConfigured: true` | Event dropped before send | Check the deployment's function logs around `triggeredAt`; retry once |
| `eventId` set but nothing in Sentry after ~5 min | Likely wrong project/environment filter, or DSN points at another project | Re-check Sentry project + environment filters first, then the Vercel env values in the Vercel UI (never paste them into chat/docs) |
| `flushed: false` | Flush timed out; delivery unproven even if an id was returned | Retry; only the Sentry-side sighting counts as proof |

Do not create a public `/api/sentry-test`-style route to make this easier:
anyone could then flood the Sentry quota and fabricate error signal.

## 2. Instatus monitor verification

### What the monitor should poll

- **Target:** `https://www.syncbay.app/api/status`
- **Expected:** HTTP 200 with a JSON body containing `checkedAt`, `overall`
  (`operational` / `degraded` / `outage` / `partial`), `externalStatusUrl`
  and `components[]`. The payload is allowlisted and cached server-side 30 s,
  so polling more often than ~1 minute adds no signal.
- **Caveat that decides the component label:** `/api/status` returns HTTP 200
  even when `overall` is `degraded`/`outage` (state is in the body, so a
  transport failure is distinguishable from a platform outage). A
  status-code-only monitor therefore proves only "control plane reachable",
  and its Instatus component must be labelled that way. If the Instatus
  monitor supports a keyword/body check, assert `"overall":"operational"`
  and only then label it as platform health.
- Do not point the monitor at `syncbay.instatus.com` or (if created)
  `status.syncbay.app` — that monitors the status page, not Syncbay.
  `/status` (HTML) is an acceptable fallback target but is heavier and has
  the same always-200 limitation.

### Operator steps

1. In the Instatus dashboard for `syncbay.instatus.com`, open the monitor
   list. Confirm a monitor exists with the exact target above; create/fix it
   if it points anywhere else (apex, `/`, a preview URL, the Instatus page
   itself).
2. Confirm the check interval (≥ 1 minute), the expected status/keyword per
   the caveat above, and which public component it drives — with the honest
   label.
3. Confirm the last-check timestamp is recent and advancing, and send a test
   notification to the operator channel. Do **not** take production down to
   test alerting.
4. Record: monitor target, interval, keyword check yes/no, component label,
   date verified. Only then tick the ROADMAP monitor box.

## 3. `status.syncbay.app` — decision options

Undecided; owner decision. `/status` and `/api/status` already link the
Instatus page, so none of these blocks Phase A.

- **A. CNAME to Instatus (recommended if free on the current plan).**
  First confirm in the Instatus dashboard that the current plan supports a
  custom domain — do not assume it. Then: add the custom domain in Instatus,
  copy the exact CNAME target it gives, and create `status` CNAME → that
  target in Vercel DNS (Syncbay's nameservers are Vercel's). Check the
  wildcard `*.syncbay.app` attachment does not capture the hostname (a
  specific record should win, but verify), wait for TLS issuance on the
  Instatus side, and confirm `https://status.syncbay.app` serves the
  Instatus page while customer subdomains still route normally. Benefit:
  memorable URL, still hosted off the control plane.
- **B. Native page on the control plane.** Point `status.syncbay.app` at
  Vercel and rewrite to `/status`. Cheapest to wire, but it dies with the
  control plane it describes — the exact failure the external page exists
  for. Defer until the native Status module (Phase B–G plan) has its own
  hosting story.
- **C. Keep `syncbay.instatus.com` only (current state).** Zero DNS/plan
  risk; the link is already exposed on `/status` and in `/api/status`.
  Acceptable indefinitely if A turns out to be paid.

## Completion criteria (evidence to record before ticking ROADMAP)

- Sentry: date, environment, event id found in Sentry with the
  `syncbay_test:sentry-ingestion` tag, issue resolved/ignored afterwards.
- Instatus: monitor target/interval/keyword/label as in §2 step 4, with a
  recent last-check time and a received test notification.
- `status.syncbay.app`: chosen option (A/B/C) and, for A, the live URL
  serving the Instatus page over valid TLS.

Secrets rule, as everywhere in this repo: DSN and monitor credentials live
only in Vercel/Instatus/Sentry UIs — never in this file, chat, or commits.
