# Phase A — Sentry ingestion proof + Instatus / status verification

Status as of this runbook: **neither item is verified yet.** The Sentry SDK is
merged (PR #69), the DSN is wired in Vercel Production + Preview (PR #80), and a
guarded test trigger landed in PR #83,
but no test event has been confirmed in Sentry. The Instatus page is live at
`syncbay.instatus.com`, but its health monitor target has not been verified,
and `status.syncbay.app` was approved on 2026-12-27 (option A below)
pending an Instatus plan check — it is not live yet. This runbook is the exact operator
procedure to close both. Tick the ROADMAP boxes only with the evidence named
in "Completion criteria" — not on the basis of this document.

What the code now provides:

- `POST /api/internal/sentry-test` (PR #83) — captures one tagged test
  exception, only for a SUPER_ADMIN session or `CRON_SECRET` bearer token.
  There is deliberately **no public error-trigger endpoint**.
- `GET /api/status` includes `externalStatusUrl`
  (`https://syncbay.instatus.com`), and `/status` links to that external page,
  including in its load-error state.

## 1. Sentry ingestion check

### The guarded trigger (PR #83)

`POST /api/internal/sentry-test` — authorized only by a `CRON_SECRET` bearer
token or a SUPER_ADMIN session; unauthenticated calls get 401 and capture
nothing, and there is deliberately no public error-trigger endpoint. If
`SENTRY_DSN` is unset in that environment it returns 503 and captures
nothing. Otherwise it captures one exception, message "Syncbay Sentry test
error (guarded trigger, safe to resolve)", tag
`syncbay_test=sentry-ingestion`, through the normal scrubbed pipeline
(`src/lib/sentry-scrub.ts`, `sendDefaultPii: false`), flushes with retry
(`flushSentry`, `src/lib/sentry-flush.ts`), and returns
`{ ok: true, eventId, flushed: true, note }` — never the DSN. If the
flush times out it returns **502** (`flushed: false`) instead of claiming
success for an event the frozen function may drop; retry the trigger.
Real request errors (`onRequestError`) likewise flush inside Next
`after()` so delivery completes before the instance freezes.

### Operator steps (production)

1. Sign in to `https://www.syncbay.app` as a SUPER_ADMIN staff account, open
   the staff console (`/admin`) Overview → Diagnostics, and click
   **Send Sentry test event** (PR #85). It fires the guarded endpoint
   same-origin and shows the returned event id. That is the whole trigger;
   steps 3-5 below still apply.
2. Equivalent fallback, in that tab's browser console, run exactly one
   invocation:

   ```js
   await fetch("/api/internal/sentry-test", {
     method: "POST",
     credentials: "same-origin",
   }).then(async (r) => ({ status: r.status, body: await r.json() }));
   ```

   (Alternative, from an operator terminal that already holds the secret:
   `curl -X POST https://www.syncbay.app/api/internal/sentry-test -H "Authorization: Bearer $CRON_SECRET"` —
   never paste the secret value into chat, docs, or a commit.)
3. Record the HTTP status, `eventId`, and the time you fired it.
4. In Sentry, open the `syncbay` project, environment `production`, and
   search `syncbay_test:sentry-ingestion` (or paste the event id). Confirm
   the event arrived at that time and contains no user/email/cookie data,
   no client IP (`Forwarded`/`X-Forwarded-For`/`X-Vercel-Proxied-For`),
   no `X-Vercel-Ip-*` geo headers or `geo`, and no `server_name`.
   Then resolve/ignore that issue so it does not pollute triage.
5. Optionally repeat once against a Preview deployment to prove the Preview
   DSN separately; note which environment each event id came from.

### Reading the result

| Result | Meaning | Next step |
| --- | --- | --- |
| 200 + `eventId`, event found in Sentry | Ingestion proven for that environment | Record evidence, tick ROADMAP |
| 401 | Not a SUPER_ADMIN session / wrong bearer token | Sign in as SUPER_ADMIN (or check the operator-held secret); nothing was captured |
| 502 + `flushed: false` | Event captured but flush timed out; delivery unproven | Retry the trigger; check Sentry status/quota if it repeats |
| 503 | `SENTRY_DSN` unset in that environment, Sentry disabled | Set it in Vercel (value via Vercel UI only), redeploy, retry |
| 200 + `eventId` but nothing in Sentry after ~5 min | Likely wrong project/environment filter, or DSN points at another project | Re-check Sentry project + environment filters first, then the Vercel env values in the Vercel UI (never paste them into chat/docs) |

Do not add a public error-trigger route to make this easier: anyone could
then flood the Sentry quota and fabricate error signal.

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

**Decision recorded 2026-12-27: option A approved** (CNAME to
Instatus), pending confirmation that the current Instatus plan
supports a custom domain. Until that plan check, the DNS record, and
TLS are all verified, the live state remains option C
(`syncbay.instatus.com` only) and `/status` code/links are unchanged.
`/status` and `/api/status` already link the Instatus page, so none of
these blocks Phase A.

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
