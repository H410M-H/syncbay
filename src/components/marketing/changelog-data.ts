/**
 * Changelog entries, transcribed from ROADMAP.md in this repository.
 * Dates are exactly as recorded there; entries whose section in
 * ROADMAP.md carries no date say so instead of inventing one. Internal
 * infrastructure identifiers from the roadmap are omitted — only the
 * customer-facing change is described.
 */
export interface ChangelogEntry {
  version: string;
  /** ISO date as recorded in ROADMAP.md, or null when it records none. */
  date: string | null;
  title: string;
  changes: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "Truth sweep",
    date: "2026-12-27",
    title: "Billing and infrastructure copy corrected",
    changes: [
      "Public copy corrected to match what is live: billing is Polar-only (Merchant of Record); Stripe is not used. Platform data runs on Amazon RDS PostgreSQL, the Syncbay-managed runner is an EC2 host, and DNS/control plane are on Vercel. Earlier Aurora/Stripe references in this changelog are superseded history.",
      "Routing copy corrected: requests reach apps through Vercel DNS and the Syncbay edge proxy to the runner host. Cloudflare provides R2 storage and tunnel connectivity only where configured.",
      "Security hardening merged: API-token scope ceilings and expiry, runner resource caps, and fail-closed secret encryption.",
    ],
  },
  {
    version: "Control plane",
    date: "2026-12-25",
    title: "Vercel control-plane cutover",
    changes: [
      "Production control plane moved to Vercel (PR #35; Dependabot fix PR #36 merged 2026-12-25), with www.syncbay.app as the primary host and the apex redirecting to it.",
      "AWS keeps the database, scheduled jobs and the runner hosts; the Amplify deployment is a manual-only fallback.",
    ],
  },
  {
    version: "v2.3",
    date: "2026-12-18",
    title: "Alerts, backups browser, public status",
    changes: [
      "Crash-state and error-rate alerts: owners/admins are emailed when an app cannot be healed, and when a service's 5xx rate stays above 20% for 5 minutes.",
      "Database backup browser and on-demand backup trigger in the Data view.",
      "Per-service build cache shared between deployments (BuildKit cache mounts).",
      "Public /status page with platform health, runner state and recent crashes (anonymized).",
      "Template manifest in the new-project wizard: env vars and services-to-provision pre-filled from syncbay.json.",
      "Read-only database role for Query Studio and the Data view.",
      "Security audit published in the repository (SECURITY_AUDIT.md).",
    ],
  },
  {
    version: "v2.2",
    date: "2026-12-17",
    title: "Health probe fix, staff Customers tab",
    changes: [
      "Health probe now retries for about 3.5 minutes and probes both /health and / on every round, so heavy cold starts are not failed early.",
      "Google sign-in live alongside GitHub.",
    ],
  },
  {
    version: "v2.1",
    date: "2026-12-16",
    title: "Security headers and www",
    changes: [
      "Security headers added across the site: HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy and a Content Security Policy.",
      "www.syncbay.app became the primary host for sign-in and the dashboard.",
    ],
  },
  {
    version: "v1.7",
    date: "2026-12-16",
    title: "Security and data safety",
    changes: [
      "Environment variables encrypted at rest with AES-256-GCM.",
      "Per-service Docker networks, so an app and its managed databases are isolated from other tenants on the same runner.",
      "Managed database backups to Cloudflare R2, with a weekly scheduled sweep.",
      "Runner launch specs persisted, so restart and rollback keep working after a runner restart.",
    ],
  },
  {
    version: "v1.6",
    date: "2026-12-16",
    title: "Runner high availability and ops hardening",
    changes: [
      "Second runner host provisioned as a hot standby.",
      "Health-monitor email alerts to workspace owners/admins when an app is auto-healed.",
      "Deployment pages show which builder and detected stack produced the build.",
      "Monthly invoicing catch-up runs on days 1–7, so a cron outage on the 1st no longer skips a month.",
    ],
  },
  {
    version: "v1.5 observability",
    date: "2026-12-15",
    title: "Tracing, dashboards and budget alerts",
    changes: [
      "OpenTelemetry instrumentation in the control plane, with dashboards, alerts, log-retention policies and budget alerting.",
    ],
  },
  {
    version: "AWS migration",
    date: "2026-12-14",
    title: "Database and scheduled jobs on AWS",
    changes: [
      "Database migrated to Amazon Aurora Serverless v2.",
      "Scheduled platform jobs moved to EventBridge Scheduler invoking AWS Lambda.",
    ],
  },
  {
    version: "v1.5",
    date: null,
    title: "Keep apps up, build any stack",
    changes: [
      "Health monitor: live apps probed every minute and restarted (or redeployed) after two failed probes, with cooldown and audit.",
      "Visitors see a self-refreshing “restarting” page instead of a CDN error while an app is down.",
      "Generated Dockerfiles for Node/Next.js, Angular/React/Vue/static SPAs, Python (Flask, FastAPI, Django), Go, Rust, PHP/Laravel, Java, Ruby, Deno and Bun.",
      "Data view per project: test connections and browse databases, buckets and volumes.",
      "Security review fixes: repository symlinks never followed by the runner, runner secrets never passed to apps, Query Studio read mode hardened.",
    ],
  },
  {
    version: "v1.4",
    date: null,
    title: "Staff console and security",
    changes: [
      "Syncbay session cookies stripped from traffic forwarded to customer apps; workspace endpoints no longer return password hashes.",
      "Staff console with roles, reason-gated actions and an append-only staff audit log.",
      "Public abuse reports and a moderation queue.",
    ],
  },
  {
    version: "v1.3",
    date: null,
    title: "Availability and build reliability",
    changes: [
      "Always-on by default: scale-to-zero is opt-in per service.",
      "Zero-downtime deploys: the live version keeps its route while a new one builds and after a failed release.",
      "120-second health window, crash detection with the container's output, and detection of the port an app really listens on.",
      "Environment values travel in the process environment, never on a command line or in a log.",
      "Private database networking over the Docker bridge on the same runner.",
    ],
  },
  {
    version: "v1.2",
    date: null,
    title: "Operations",
    changes: [
      "Project actions: redeploy, pause, resume, rename, delete.",
      "Live dashboard analytics and per-deployment traffic counters; canary rollback uses real 5xx data.",
      "Secrets redacted from logs.",
    ],
  },
  {
    version: "v1.1",
    date: null,
    title: "Backend de-mocked",
    changes: [
      "Stateless web terminal with signed session tokens.",
      "Single-use nonces on every signed runner request.",
      "Durable deploys with cron recovery, supersede/stop on redeploy, real pause/delete/restart/rollback.",
      "Persistent deployment logs, hourly usage metering, spending caps and scale-to-zero crons.",
      "Real DNS domain verification, Stripe billing and real Cloudflare R2 buckets.",
      "DB-backed cron jobs, WAF rules, canary routing and Query Studio (read-only by default).",
    ],
  },
  {
    version: "v1.0",
    date: null,
    title: "Baseline",
    changes: [
      "Core platform: PR preview pipeline, runner drivers, tunnel ingress, edge registry, cold-start splash and end-to-end test suites.",
      "Deployment logs sync, auto-deploy webhook and dashboard UX.",
      "Global edge tunnel and custom-domain ingress.",
      "Google sign-in and generated-hostname resolution.",
    ],
  },
];
