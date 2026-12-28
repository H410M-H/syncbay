"use client";

import Link from "next/link";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import { useMemo, useState } from "react";
import "./docs.css";

const sections = [
  {
    group: "Start here",
    items: [
      ["overview", "Overview", "The Syncbay platform model and core concepts"],
      ["quickstart", "Quickstart", "Deploy your first service from GitHub"],
      ["architecture", "Architecture", "Control plane, runner hosts and edge routing"],
    ],
  },
  {
    group: "Platform",
    items: [
      ["projects", "Projects & workspaces", "Teams, environments, roles and audit log"],
      ["services", "Services", "Web services, always-on and scale-to-zero"],
      ["deployments", "Deployments", "Builds, releases, rollbacks and previews"],
      ["databases", "Managed databases", "PostgreSQL, Redis/Valkey and MySQL (beta) on the runner"],
      ["buckets", "Buckets & volumes", "Cloudflare R2 buckets (currently unavailable) and persistent volumes"],
      ["crons", "Cron jobs", "Scheduled HTTP calls to your services"],
      ["edge", "Domains & routing", "Hostnames, custom domains, TLS, WAF and canaries"],
    ],
  },
  {
    group: "Developers",
    items: [
      ["configuration", "Configuration", "Environment variables, secrets and references"],
      ["builds", "Builds & runtimes", "Dockerfiles, stack templates, Nixpacks, ports, health checks"],
      ["templates", "Templates & syncbay.json", "One-click templates and the manifest format"],
      ["manifest", "syncbay.json reference", "Every manifest field, type, default and validation rule"],
      ["api-auth", "API authentication", "Bearer tokens, scopes and CI guidance"],
      ["api", "REST API", "Tokens and resources"],
      ["openapi", "OpenAPI reference", "Download the machine-readable API contract"],
      ["integrations", "GitHub", "Sign-in, push deploys and pull request previews"],
    ],
  },
  {
    group: "Operate",
    items: [
      ["observability", "Logs & metrics", "Live logs, CPU, memory and traffic"],
      ["shell", "Web Shell", "A shell inside your running container"],
      ["security", "Security", "Isolation, secrets, WAF and abuse reports"],
      ["billing", "Usage & billing", "Rate card, credits, invoices and spending caps"],
      ["plans", "Plans & limits", "Plan prices, included credits and enforced limits"],
      ["troubleshooting", "Troubleshooting", "Common failures and what to check"],
    ],
  },
];

const topics = sections.flatMap((section) => section.items.map(([id, title, description]) => ({ id, title, description, group: section.group })));

type DocsTable = { title: string; head: string[]; rows: string[][] };
const content: Record<string, { eyebrow: string; title: string; intro: string; cards: [string, string, string][]; code?: string; tables?: DocsTable[] }> = {
  overview: {
    eyebrow: "Start here / Platform",
    title: "A hybrid PaaS for shipping from GitHub",
    intro: "A workspace contains projects; projects contain environments and services; every release of a service is a deployment with its own build, logs and status. The control plane (dashboard and API) runs on Vercel, with platform data on AWS; your apps run on attached Linux runner hosts and receive traffic through the Syncbay edge proxy on Vercel. Cloudflare is used for R2 storage and tunnel connectivity only where configured.",
    cards: [
      ["Projects", "A project groups environments, services, domains, databases and buckets.", "Names are unique per workspace."],
      ["Services", "A service is a deployable app built from a GitHub repository.", "Each service has its own variables, port, health check and deployment history."],
      ["Deployments", "Every release is a deployment with build logs, runtime logs and a status.", "Roll back to an earlier deployment from the console."],
      ["Environments", "Every project starts with production and preview environments; pull requests get their own pr-<n> environment.", "Services, databases and variables live inside an environment."],
      ["Workspaces & roles", "A workspace is the team and billing boundary, with Owner, Admin, Member and Viewer roles.", "Plan limits (services, members, custom domains) apply per workspace — see Plans & limits."],
      ["Ways to deploy", "Push to the tracked branch, merge a pull request, click redeploy, call the REST API, or deploy from GitHub Actions after your CI passes.", "Every path creates the same kind of deployment, with build logs and a status."],
    ],
  },
  quickstart: {
    eyebrow: "Start here / 01",
    title: "Deploy a service from GitHub",
    intro: "Sign in with GitHub, Google or email, create a project, pick a repository and branch, and deploy. Connecting GitHub is what enables private repositories, push deploys and pull request previews. Syncbay uses your Dockerfile if there is one, otherwise it generates one for the detected stack or falls back to Nixpacks.",
    code: "# after the first deploy, every push to the tracked branch deploys again\ngit commit -am \"feat: new page\"\ngit push origin main",
    cards: [
      ["1. Create a project", "Open the dashboard and choose New Project, start from a template at /templates, or deploy any public repo with /new?repo=<github url>.", "Projects can also be created over the REST API (full-access token)."],
      ["2. Add a service", "Select a repository and branch. Set the port your app listens on, or let the runner detect it — a detected port is saved for the next deploy.", "Your app should answer /health (or /) once it is ready, and bind to 0.0.0.0. PORT and HOST are set for you."],
      ["3. Watch the release", "Follow the build and runtime logs, then open the service's <service>-<env>.syncbay.app host.", "Traffic only moves to the new version after it passes its health check; a failed release leaves the live version serving."],
      ["Add variables & data", "Set environment variables and secrets per service; create a managed database and its URL is injected for you.", "See Configuration and Managed databases."],
      ["Custom domain", "Add your domain and create the TXT and CNAME records Syncbay shows you.", "Custom domains need the Pro plan or higher."],
      ["CI-gated production", "By default, tracked-branch pushes deploy automatically. Turn off Deploy on push in service settings to deploy from GitHub Actions only after your checks pass.", "Use a deploy-only API token in CI, never a full-access one."],
    ],
  },
  architecture: {
    eyebrow: "Start here / Concepts",
    title: "How Syncbay is organized",
    intro: "The control plane (dashboard, API and billing) runs on Vercel, with platform data in Amazon RDS PostgreSQL on AWS and DNS on Vercel; scheduled platform jobs run every minute (deploys, health, crons) and every 15 minutes (sleep, usage, caps, invoices, retention). Builds, apps and managed databases run on runner hosts — Linux servers (Syncbay-managed EC2 or your own) running the Syncbay runner daemon. Customer traffic reaches them through Syncbay's edge proxy.",
    cards: [
      ["Control plane", "Stores projects, deployments, logs and billing, and sends signed jobs to runners.", "Control-plane-to-runner requests are HMAC-signed with a timestamp and single-use nonce."],
      ["Runner host", "Clones, builds and runs services in Docker containers, and provisions databases next to them.", "Builds run one or two at a time depending on host size; further deploys queue."],
      ["Edge", "Vercel DNS/TLS for syncbay.app hosts; Syncbay's edge proxy applies WAF rules, rate limits and canary splits before forwarding to the runner.", "Only versions that passed their health check receive traffic."],
      ["Isolation", "Each service's containers run on their own Docker network; its databases join only that network.", "Syncbay session cookies are stripped from traffic forwarded to your app."],
      ["Durable deploys", "Deployments are recorded as jobs before they run, so a control-plane restart does not lose them; a recovery sweep settles stuck deployments.", "A deployment that cannot reach a configured runner is refused up front, not failed halfway."],
    ],
  },
  projects: {
    eyebrow: "Platform / Projects",
    title: "Projects & workspaces",
    intro: "A workspace is your team and billing boundary. Members have one of four roles; projects belong to a workspace and contain environments such as production, preview and per-pull-request pr-<n> previews. Project names are unique per workspace.",
    cards: [
      ["Roles", "Owner, Admin, Member and Viewer.", "Viewers are read-only: they cannot run queries, list Redis keys, see database passwords, get bucket download links, open a shell, create API tokens, wake or delete services."],
      ["Owner/Admin only", "Rollbacks, Query Studio write mode, backup restore requests and project deletion need Owner or Admin.", "Members can deploy, manage services, databases and variables."],
      ["Project actions", "Redeploy, pause or resume every service in a project at once (paused services are skipped on redeploy), rename it, or delete it.", "Deleting a project stops its services and releases its domains; there is no restore. Delete is refused if a service sits on a runner Syncbay cannot reach, so nothing is orphaned."],
      ["Invites & limits", "Invite members by email with a role; pending invites count toward the plan's member limit.", "Free and Hobby include 1 member, Pro 5, Max 15, Team unlimited."],
      ["Audit log", "The workspace audit log records invites, role changes, API tokens, rollbacks, automatic restarts/heals, spending-cap changes, billing invoices and restore requests.", "Find it under Audit in the dashboard."],
    ],
  },
  services: {
    eyebrow: "Platform / Services",
    title: "Services",
    intro: "A service is a web app built from a repository, with its own variables, port, health check and deployment history. Services are always-on by default, so they keep running between requests and have no cold start. Each service gets a <service>-<env>.syncbay.app host (suffixed if that name is already taken).",
    cards: [
      ["Always-on", "The default. If an always-on service is found sleeping, Syncbay starts it again automatically.", "Paused services stay stopped until you resume them; push deploys skip paused services."],
      ["Scale-to-zero", "Opt in per service. After the idle timeout (30 minutes by default, configurable 1 minute–24 hours) with no requests, the service sleeps; visitors see a start-up page.", "An Owner, Admin or Member wakes it from that page, or by redeploying. Waking is refused while the workspace is over its spending cap."],
      ["Ports", "Set the port your app listens on. If the app listens on a different port, the runner detects it, maps traffic to it and saves it as the service port.", "Bind to 0.0.0.0, not 127.0.0.1. PORT and HOST=0.0.0.0 are injected."],
      ["Health check", "Set a health-check path (default /health); / is always tried as a fallback. Any HTTP status below 500 counts as answering.", "Traffic moves only after the new instance answers; see Builds & runtimes for timing."],
      ["Deploy on push", "On by default: a push to the tracked branch deploys. Turn it off to deploy only from GitHub Actions or the API.", "Pull request previews keep working either way."],
      ["Instance types", "Services carry an instance type (Lite by default; Standard-1 available in settings, larger tiers coming with larger runners). Resource caps are rolling out.", "Billing is by measured usage, not by instance type — the tier sets resource caps. See Usage & billing."],
    ],
  },
  deployments: {
    eyebrow: "Platform / Deployments",
    title: "Deployments",
    intro: "A deployment builds your code and starts it next to the live version. Traffic moves only after the new instance answers its health check; a failed release leaves the live version serving. Statuses: QUEUED, BUILDING, DEPLOYING, ACTIVE, CRASHED, SLEEPING, FAILED, CANCELLED, SUPERSEDED.",
    cards: [
      ["Redeploy, rebuild, clean rebuild", "A fast redeploy reuses the previous build's image. A rebuild builds again but keeps every cache. A clean rebuild purges build caches and rebuilds without the Docker layer cache.", "A redeploy of a failed build rebuilds automatically. All three are available from the deployment menu and the API."],
      ["Rollback", "Owners and Admins can roll back to an earlier deployment with a successful build. Syncbay revives the earlier instance when possible, otherwise redeploys its build while the current version keeps serving.", "You cannot roll back to a failed deployment or one that is already active. Rollbacks are audit-logged."],
      ["Restart & pause", "Restart an instance in place, or pause a service to stop it and serve the sleeping page until resumed.", "Resuming wakes the most recent sleeping deployment."],
      ["PR previews", "Opening a pull request creates a pr-<n> environment with its own <service>-pr-<n>.syncbay.app host, cloned from the service.", "Syncbay posts a syncbay/preview commit status and comment; previews scale to zero and the environment is destroyed when the PR closes."],
      ["Supersede & recovery", "Starting a new deployment supersedes an in-flight one for the same service. Stuck deployments are settled by a recovery sweep and their error is kept on the deployment.", "The deployment keeps the error message and the end of the build or app output."],
    ],
  },
  databases: {
    eyebrow: "Platform / Databases",
    title: "Managed databases",
    intro: "Create PostgreSQL 16 (optionally with pgvector), Redis 7 or Valkey 8, or MySQL 8 (beta, pending real-server verification). Databases are provisioned on the runner (Docker containers, or native Postgres/Redis where Docker is unavailable) and health-checked. Connection URLs are injected into your services without overriding variables you set.",
    code: "# injected variables (oldest database wins a shared key; your own keys always win)\nDATABASE_URL=postgresql://…   # PostgreSQL only\nREDIS_URL=redis://…           # Redis / Valkey only\n<NAME>_URL=…                  # every database, e.g. MAIN_DB_URL; the only key for MySQL",
    cards: [
      ["Connect", "Apps on the same runner reach the database over a private address (the URL is rewritten for them at deploy time); external tools use the public host and port in the URL.", "The Databases page shows how to connect pgAdmin/DBeaver/psql over an SSH tunnel. Viewers see the URL with the password masked."],
      ["Data view", "Test the connection (real SELECT 1 / VERSION() / PING plus the runner probe), see the server version, browse tables or keys and preview 50 rows read-only.", "Open it from a project's Data tab."],
      ["Query Studio (currently unavailable)", "Currently unavailable until the runner update is verified. Read-only by default: SELECT/WITH/VALUES/TABLE/SHOW/EXPLAIN/DESCRIBE only, single statement, read-only transaction (read-only Postgres role when available), 10 s timeout, 1000-row cap, values truncated at 64 KiB. Redis read mode accepts read commands only.", "Write mode needs Owner or Admin; Safe Mode (on by default) blocks DROP, TRUNCATE, DELETE without WHERE, ALTER … DROP and FLUSHALL/FLUSHDB. Viewers cannot run queries or list Redis keys."],
      ["Backups (PostgreSQL)", "On-demand PostgreSQL backups (pg_dump to Cloudflare R2) can be triggered from the Data view; backups are currently unavailable until platform R2 configuration is verified, and no scheduled backup is offered.", "Redis/Valkey and MySQL backups are not supported yet, and no backup retention period is guaranteed. Keep your own backups of critical data."],
      ["Restore", "One-click restore is not available yet: requesting a restore from the Data view records the request for our team to action; do not rely on it as a self-service restore.", "Restore requests need Owner or Admin and are audit-logged."],
      ["Delete", "Deleting a database asks you to type its name, tears down the runner container and volume, and removes injected variables that still point at it.", "Viewers cannot delete databases. There is no undo."],
    ],
  },
  buckets: {
    eyebrow: "Platform / Storage",
    title: "Buckets & volumes",
    intro: "Buckets are private Cloudflare R2 buckets and are currently unavailable until platform R2 configuration is verified. Volumes are persistent directories mounted into a service on its runner. No per-bucket credentials are issued; objects are shared through presigned URLs.",
    cards: [
      ["Buckets", "List objects by folder, upload and download through presigned URLs (default expiry 1 hour, configurable 60 seconds to 7 days).", "Viewers cannot download or upload objects. Reference a bucket in variables with ${{ Name.NAME }} and ${{ Name.ENDPOINT }}."],
      ["Volumes", "Attach a volume with an absolute mount path such as /data; it survives redeploys of the service. Names and mount paths must be unique per service.", "Volume size is recorded but not enforced yet, and there are no volume snapshots. Keep your own backups of critical files."],
      ["Browse files", "The Data view lists up to 500 entries per folder and previews files up to 64 KiB, read-only; binary files report size and type only.", "Symlinks are listed but never followed. Viewers cannot preview volume files."],
    ],
  },
  crons: {
    eyebrow: "Platform / Crons",
    title: "Cron jobs",
    intro: "A cron job calls a path on your service on a 5-field cron schedule (UTC). Due jobs are picked up by a scheduler that runs every minute and are claimed with a lease, so an occurrence never runs twice.",
    code: "# example: every day at 03:30 UTC\n30 3 * * *   POST /api/cron/cleanup",
    cards: [
      ["Schedules & requests", "Standard 5-field cron expressions in UTC; the finest granularity is one minute. Each job has a path, method (GET by default), optional headers and body.", "Protect the endpoint in your app (for example with a secret header) — Syncbay calls it over HTTP like any client."],
      ["Timeouts & retries", "Per-attempt timeout defaults to 10 s (configurable 1–60 s). Network errors, timeouts, 5xx and 429 answers are retried (2 retries by default) with exponential backoff; other 4xx answers are not retried.", "Each run is recorded as SUCCESS, FAILED or TIMEOUT with status code, attempts and duration."],
      ["Import from Vercel", "Import a Vercel JSON config to translate its cron schedules into Syncbay cron jobs (duplicates are skipped) and set a site-wide rate limit.", "Security headers in the config are reported in the import result, not applied automatically. Find the importer in the DevOps suite."],
    ],
  },
  edge: {
    eyebrow: "Platform / Edge",
    title: "Domains & routing",
    intro: "Every service gets a <service>-<env>.syncbay.app host. Custom domains (Pro plan and higher) are verified through DNS and served with TLS; Syncbay's edge proxy applies WAF rules, rate limits and canary splits before forwarding to the runner.",
    code: "# records Syncbay asks you to create for app.example.com\nTXT    _syncbay-challenge.app.example.com   syncbay-verification=<token shown in dashboard>\nCNAME  app.example.com                      cname.syncbay.app",
    cards: [
      ["Custom domains", "Create the TXT and CNAME records Syncbay shows you, then verify. The domain moves PENDING → VERIFYING → ACTIVE once both records resolve (apex domains with CNAME flattening are matched by A records).", "A verified domain serves the same live version as the service's own host. DNS errors are shown per record so you can see which one is missing."],
      ["TLS", "Where Cloudflare SSL for SaaS is enabled for the zone, the certificate must also become active before the domain goes ACTIVE.", "If verification succeeds by DNS only, the dashboard says so — TLS then has to come from your own setup in front of Syncbay."],
      ["WAF & rate limits", "Per-service IP allow/block (IPv4/IPv6 CIDR), country blocks, path blocks and per-IP rate limits (requests per minute), answering 403 or 429.", "Syncbay session cookies are stripped before traffic reaches your app."],
      ["Canary releases", "Split traffic by weight between a stable and a canary release, pinned per visitor by a 24-hour cookie.", "The canary rolls back automatically when its 5xx rate (including proxy network errors) reaches your threshold."],
    ],
  },
  configuration: {
    eyebrow: "Developers / Configuration",
    title: "Configuration",
    intro: "Set environment variables per service and mark secrets. Reference other resources with ${{ Name.FIELD }} variables, resolved at deploy time. Names match case- and separator-insensitively (Postgres, postgres and POSTGRES are the same target).",
    code: "DATABASE_URL=${{ Postgres.URL }}\nDB_HOST=${{ Postgres.HOST }}\nAPI_URL=${{ api.URL }}\nMEDIA_BUCKET=${{ media.NAME }}\nSHARED=${{ WORKSPACE_VAR }}",
    cards: [
      ["Reference fields", "Databases: URL, HOST, PORT, USER, PASSWORD, DATABASE, REGION, PROVIDER. Services: URL, HOST, PORT. Buckets: NAME, ENDPOINT. A bare ${{ KEY }} looks up system, environment, then workspace variables.", "References can chain; cycles and unresolved references fail the deploy with the offending expression named."],
      ["Secrets", "Secret values are masked in the console and in web shell output, stay off command lines, and are redacted from log lines.", "Secret values are never shown again in full after saving."],
      ["Injected variables", "Managed database URLs are added automatically (DATABASE_URL / REDIS_URL / <NAME>_URL); your own keys always win and the oldest database wins a shared key.", "PORT and HOST=0.0.0.0 are set by the runner."],
      ["Builder", "Set SYNCBAY_BUILDER to auto, template, nixpacks or dockerfile to choose how the service is built. An unrecognised value falls back to auto with a warning in the build log.", "auto tries your Dockerfile, then a stack template, then Nixpacks."],
    ],
  },
  builds: {
    eyebrow: "Developers / Builds",
    title: "Builds & runtimes",
    intro: "The runner clones your repository (5-minute clone budget) and builds a Docker image (20-minute build budget): from your Dockerfile, from a Syncbay-generated Dockerfile for the detected stack, or with Nixpacks. SYNCBAY_BUILDER chooses; auto is Dockerfile → template → Nixpacks.",
    cards: [
      ["Stack templates", "Node (Express, Fastify, Koa, hapi, Hono, NestJS, Next.js, Nuxt, Remix/React Router, SvelteKit, Astro), static SPAs (Angular, Vite with React/Vue/Svelte/Solid/Preact, Vue CLI, plain HTML), Python (Flask, FastAPI, Django), Go, Rust, PHP/Laravel, Java/Spring Boot, Ruby/Rails, Deno, Bun.", "The generated file is Dockerfile.syncbay, regenerated every build; your files are never overwritten. SvelteKit needs adapter-node or adapter-static."],
      ["Node versions", "The template builder reads .nvmrc / .node-version, then engines.node, else Node 22. Nixpacks projects that pin nothing also build with Node 22.", "Set NIXPACKS_NODE_VERSION or NODE_VERSION to choose another major version."],
      ["Root directory & commands", "Monorepos: set the service root directory (must stay inside the repository). Build and start commands can be overridden per service.", "With no Dockerfile, no recognised stack and no Nixpacks, the build fails and says what was missing instead of running your repo unsandboxed."],
      ["Start-up & health", "The runner probes the health path (default /health, then /) for up to 120 seconds, detects the port your app actually listens on and re-maps to it, and fails fast if the container exits — with the exit code and last output.", "The control plane then probes again before moving traffic; any status below 500 counts as answering. Bind to 0.0.0.0 — an app listening only on 127.0.0.1 gets a hint in the log."],
      ["Caches", "Build caches are kept per service between deployments; a clean rebuild purges them and bypasses the Docker layer cache.", "A failed template build is not retried with another builder — set SYNCBAY_BUILDER=nixpacks to try Nixpacks instead."],
    ],
  },
  templates: {
    eyebrow: "Developers / Templates",
    title: "Templates & syncbay.json",
    intro: "One-click templates are open-source repositories under github.com/MSNS-DEV. Each carries a syncbay.json at its root that declares its port, health check, backing databases and variables; Syncbay provisions the databases and deploys the app. Any repository can ship the same file — deploy it with /new?repo=<github url>.",
    code: "{\n  \"name\": \"My App\",\n  \"port\": 8000,\n  \"healthcheckPath\": \"/health\",\n  \"services\": [\n    { \"type\": \"postgres\", \"extensions\": [\"vector\"] },\n    { \"type\": \"redis\", \"env\": \"CACHE_URL\" }\n  ],\n  \"env\": [\n    { \"key\": \"JWT_SECRET\", \"secret\": true, \"generate\": \"secret\" },\n    { \"key\": \"ADMIN_EMAIL\", \"required\": true, \"description\": \"First admin login\" },\n    { \"key\": \"LOG_LEVEL\", \"default\": \"info\" }\n  ]\n}",
    cards: [
      ["Catalog", "Browse the templates at /templates, or deploy any repo with /new?template=<owner/repo> or /new?repo=<github url>.", "Public repositories need no GitHub connection; private ones use your workspace GitHub token. A missing syncbay.json is fine — a plain service is created."],
      ["Services", "postgres (optionally with the pgvector extension), redis or valkey — up to 6. Their URLs are injected as DATABASE_URL / REDIS_URL, or the env key you name, plus <NAME>_URL.", "MySQL cannot be declared in syncbay.json yet; create it from the Databases page."],
      ["Variables", "Declare required variables, defaults, descriptions and secrets (up to 60). generate: \"secret\" creates a random 32-byte hex value on the server unless you type one.", "Missing required variables are reported before anything is created. Retrying a template deploy reuses the service, databases and generated secrets from the first attempt."],
      ["Validation", "The manifest is validated on the server before anything is created: unknown keys are ignored, the file is capped at 32 KiB, and it never runs code or names an image.", "Errors name the field, e.g. \"services.0.extensions: extensions are only supported on postgres services\"."],
    ],
  },
  api: {
    eyebrow: "Developers / API",
    title: "REST API",
    intro: "The REST API under /api/v1 uses Bearer API tokens created in the dashboard (sb_live_…; shown once, stored hashed). Every token belongs to one workspace and has a scope: read-only, deploy-only or full access. Any active token can read; writes check the scope per endpoint. Errors are JSON: { \"error\": \"…\" }.",
    code: "curl -H \"Authorization: Bearer $SYNCBAY_API_TOKEN\" \\\n  https://www.syncbay.app/api/v1/projects\n\n# deploy a service (deploy-only or full-access token)\ncurl -X POST -H \"Authorization: Bearer $SYNCBAY_API_TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"serviceId\":\"<service-id>\",\"commitSha\":\"<sha>\"}' \\\n  https://www.syncbay.app/api/v1/deployments",
    cards: [
      ["Scopes", "READ_ONLY reads everything. DEPLOY_ONLY also creates services and triggers/redeploys deployments — use it for CI. FULL_ACCESS also creates projects and databases.", "Viewers cannot create tokens. Revoke a token in the dashboard and it stops working immediately; revoked, invalid or suspended-account tokens answer 401."],
      ["Resources", "GET/POST /projects, GET/POST /services, GET/POST /deployments, GET/POST /databases, plus the OpenAPI document at /openapi.json.", "There are no update/delete endpoints yet — use the dashboard for those. Dashboard-only features (domains, variables, buckets, crons, billing) are not in the REST API."],
      ["Deploy", "POST /api/v1/deployments with a serviceId queues a deployment (202) and returns deploymentId, buildId and a logsUrl. Pass deploymentId with redeploy/rebuild for a fast redeploy or clean rebuild of an earlier deployment.", "It answers 412 (code RUNNER_NOT_CONFIGURED) when no runner is configured, before creating anything. Commit SHAs are resolved from GitHub when you don't pass one — never invented."],
      ["Errors", "401 missing/invalid/revoked token · 403 scope or plan limit · 404 not in your workspace · 409 duplicate project name (returns existingProjectId) · 412 runner not configured · 502 database provisioning failed.", "A duplicate project name answers 409 with the existing project's id, so retries are safe to reconcile."],
    ],
  },
  openapi: {
    eyebrow: "Developers / Reference",
    title: "OpenAPI reference",
    intro: "Download the OpenAPI 3.1 document at /api/v1/openapi.json (no auth needed) to generate clients or explore the API. It covers projects, services, deployments, databases and tokens, with request-body schemas for every create endpoint.",
    code: "curl https://www.syncbay.app/api/v1/openapi.json",
    cards: [
      ["Format", "OpenAPI 3.1 JSON, served by the control plane with the production and local servers listed.", "BearerAuth security scheme: Authorization: Bearer sb_live_…"],
      ["Auth & scopes", "Reads accept any active token; service creation and deploys need deploy-only or full access; project and database creation need full access.", "Create tokens in the dashboard; the raw token is shown once."],
      ["Scope of the API", "Create/list projects, services, deployments, databases and tokens (token creation is session-authenticated). No update or delete endpoints yet.", "Domains, variables, buckets, crons and billing are dashboard-only for now."],
    ],
  },
  integrations: {
    eyebrow: "Developers / GitHub",
    title: "GitHub",
    intro: "Sign in with GitHub (repo scope) to deploy private repositories. Push webhooks start deploys; pull request webhooks create preview environments. Google and email sign-in work too, but only GitHub enables push deploys and previews.",
    cards: [
      ["Push to deploy", "A push to a service's tracked branch starts a new deployment. Branch matching is exact — main and master are different branches — and the repository must match exactly. Paused services and services with Deploy on push turned off are skipped.", "Commit SHAs come from GitHub; Syncbay never invents them."],
      ["PR previews", "Opened/synchronize/reopened pull requests deploy a pr-<n> preview; a syncbay/preview commit status and a comment link the preview to the pull request.", "The preview environment is destroyed when the PR closes. Previews scale to zero between visits."],
      ["CI-gated deploys", "Turn off Deploy on push and call the reusable Syncbay deploy workflow (or POST /api/v1/deployments) from GitHub Actions after your checks pass, with a deploy-only token stored as a repository secret.", "Pin the reusable workflow to a reviewed commit SHA instead of a floating branch."],
      ["Tokens", "Unattended deploys use a working GitHub token from your workspace.", "A token GitHub rejects is cleared and skipped rather than failing every deploy."],
    ],
  },
  observability: {
    eyebrow: "Operate / Observability",
    title: "Logs & metrics",
    intro: "Follow build and runtime logs live, and see CPU, memory and traffic per deployment. Logs are kept for 30 days; metric and traffic samples for 35 days.",
    cards: [
      ["Live logs", "Lines stream as they happen and resume after a reconnect without losing the gap.", "Build errors, app errors and system lines are classified separately; secrets and URL credentials are redacted from every line."],
      ["Metrics", "CPU and memory read live from the runner; history from stored samples. No sample or random data is ever shown.", "Native (non-container) processes have no per-process counters, so their CPU/memory/egress may be absent."],
      ["Traffic", "Requests, status classes, errors, bytes and latency buckets (<50 ms, <200 ms, <1 s, ≥1 s) per deployment, sampled per minute.", "The dashboard error rate counts 5xx answers plus proxy network errors, divided by requests."],
      ["Health monitor & alerts", "Live apps are probed every minute; after two failed probes Syncbay restarts or redeploys the service (with cooldown), audit-logs it and emails workspace owners/admins.", "An error-rate alert fires when 5xx exceeds 20% over 5 minutes, at most once an hour per service. Platform status is public at /status."],
    ],
  },
  shell: {
    eyebrow: "Operate / Shell",
    title: "Web Shell",
    intro: "Open a shell inside a running container from the browser. Owners, Admins and Members can open a session; Viewers cannot.",
    cards: [
      ["Access", "Sessions use signed tokens bound to you and the service, expiring after 8 hours.", "Session state (directory, history, masked output) is stored server-side so it survives reconnects."],
      ["Masking", "Secret variable values and credentials in URLs are masked in the output.", "Masking is a safety net, not a guarantee — avoid printing secrets anyway."],
      ["Use it for", "Running migrations, inspecting files and processes, and quick checks.", "Changes inside the container are lost on the next deploy; use volumes for data that must persist."],
    ],
  },
  security: {
    eyebrow: "Operate / Security",
    title: "Security",
    intro: "What Syncbay does today to protect your apps and credentials.",
    cards: [
      ["Secrets", "Environment values stay off command lines and out of logs; tokens and URL credentials are redacted from every log line, and secret values are masked in the console and web shell.", "Secret values are never shown again in full after saving."],
      ["Isolation", "Each service's containers run on their own Docker network and its databases join only that network. Repository symlinks are never followed by the runner, and runner credentials are never passed to apps.", "Query Studio reads run in a read-only transaction, with a read-only database role where available."],
      ["Edge & sessions", "Syncbay edge proxy in front, WAF rules and rate limits per service; Syncbay session cookies are stripped from traffic forwarded to your app, so your app never sees a visitor's Syncbay session.", "API tokens are stored hashed, shown once, scoped per workspace, and stop working when revoked or when the account/workspace is suspended."],
      ["Runner channel", "Control-plane-to-runner requests are HMAC-signed with a timestamp and single-use nonce, so captured requests cannot be replayed.", "Deploys are refused up front when no runner is configured, rather than running somewhere unexpected."],
      ["Abuse", "Report abusive content or services at /report-abuse.", "Reports are reviewed in the staff console; abusive services can be taken down and workspaces suspended."],
    ],
  },
  billing: {
    eyebrow: "Operate / Billing",
    title: "Usage & billing",
    intro: "Billing is a subscription plan with included credits, plus usage from one rate card (see /pricing) above those credits. Usage is recorded per service for every completed hour and billed in USD through Polar, our Merchant of Record; prepaid credits are applied first. There is no per-seat charge.",
    cards: [
      ["Plans & limits", "Free $0 (1 service, 1 member), Hobby $5, Pro $15, Max $50, Team $100 — paid plans include the same amount in monthly credits. Custom domains need Pro or higher; service/member limits are enforced when you create them.", "Paid limits apply while your paid plan is active; otherwise the workspace falls back to Free limits."],
      ["Metered today", "Compute (active vCPU seconds), memory (GiB-hours) and network egress (GB), priced from the rate card on /pricing. Disk, database-storage and bucket-storage rates are published but not metered yet.", "Each invoice line is rounded to whole cents; the same pricing powers invoices, caps and the usage page, so estimates match the bill."],
      ["Credits & top-ups", "Plan credits land in the workspace credit balance each period; you can also top up prepaid credits ($5–$10,000 per purchase). Credits are granted only once Polar confirms payment, exactly once per payment.", "Monthly usage applies your credit balance first; any remainder is billed through Polar."],
      ["Spending cap", "Set a monthly cap per workspace. Owners and admins get an email at 80% of the cap; at 100% running services pause and sleeping services do not wake until the cap is raised.", "A $0 cap allows no paid usage at all. Cap changes are audit-logged."],
      ["Checkout & invoices", "Checkout, payment processing, tax and receipts are handled by Polar (polar.sh) as Merchant of Record; Syncbay never sees or stores your full card number.", "Payment is only needed when you subscribe or add credits."],
    ],
  },
  troubleshooting: {
    eyebrow: "Operate / Troubleshooting",
    title: "Troubleshooting",
    intro: "Most failed deployments come down to the port, the health check, a missing variable or a build error. The deployment keeps the error message, the exit code and the end of the build or app output — start there. A failed release never takes the live version down.",
    cards: [
      ["Build failed (exit code N)", "The error ends with the last build output. Fix that first; the full log streamed above it. A failed template build is not retried with another builder.", "Set SYNCBAY_BUILDER=nixpacks to try Nixpacks, or add your own Dockerfile. Builds are killed after 20 minutes, clones after 5."],
      ["No supported stack / nothing to run", "\"No supported stack was detected\" means no Dockerfile, recognised stack or Nixpacks in the root directory — check the service root directory for monorepos. \"Nothing to run\" means no start command, start script or entry point was found.", "Set a start command for the service or add a Dockerfile."],
      ["App not healthy", "\"Health check failed … no HTTP response\" — make sure the app listens on 0.0.0.0 and the expected port (or set the service port), and answers /health or / . The log hints when the app only listens on 127.0.0.1, and shows the last container output.", "\"Application container exited during startup (exit code N)\" means it crashed — the output after it is the crash. Common cause: a missing environment variable."],
      ["Runner not configured (412)", "Deploys are refused with RUNNER_NOT_CONFIGURED and an explanation when no runner is connected; nothing is created.", "Contact support if you see this on syncbay.app. API clients: treat 412 as retry-later, not as a failed deployment."],
      ["Service sleeping / won't wake", "Scale-to-zero services sleep after their idle timeout and show a start-up page; an Owner/Admin/Member wakes them. Always-on services restart themselves; paused services stay stopped until resumed.", "If waking is refused, check the workspace spending cap — services pause at 100% and do not wake until it is raised."],
      ["Plan limit reached (403)", "\"Service limit reached on the Free plan\" / \"Custom domains are not included on the Free plan\" — upgrade in Dashboard → Usage & Billing.", "Pending invites count toward the member limit."],
      ["Domain won't verify", "The verify result lists each record: missing TXT at _syncbay-challenge.<host>, TXT value mismatch, or CNAME pointing elsewhere (expected cname.syncbay.app). Fix DNS and verify again; propagation takes time.", "Custom domains need Pro or higher. A domain can be ACTIVE by DNS while TLS is still pending — the dashboard distinguishes the two."],
      ["Database problems", "Provisioning failure marks the database FAILED — delete it and create it again. Connection test distinguishes unreachable, wrong credentials and still-provisioning. MySQL URLs are injected as <NAME>_URL only, not DATABASE_URL.", "Query Studio: read mode refuses writes and file/session functions; Safe Mode blocks DROP/TRUNCATE/DELETE-without-WHERE — disable Safe Mode (Owner/Admin, write mode) only when you mean it. Queries time out at 10 s and cap at 1000 rows."],
      ["API errors", "401 = missing/invalid/revoked token (check the Bearer header and that the token wasn't revoked). 403 = scope too narrow (deploys need deploy-only+, project/database creation needs full access) or a plan limit. 404 = the id isn't in the token's workspace. 409 on project create returns existingProjectId.", "Poll GET /deployments?serviceId=… for status in CI; a 202 means queued, not live."],
      ["Cron not firing / failing", "Schedules are UTC, finest granularity one minute. Runs record SUCCESS/FAILED/TIMEOUT with the status code; 4xx (except 429) is not retried, so a 404 path fails immediately.", "Check the path exists on the service and answers within the timeout (default 10 s)."],
    ],
  },
  manifest: {
    eyebrow: "Developers / Reference",
    title: "syncbay.json reference",
    intro: "The template manifest Syncbay reads from a repository root when deploying. Every field is optional — {} is valid — unknown keys are ignored, the file is capped at 32 KiB, and it never runs code or names an image. Validation happens on the server before anything is created, and errors name the field.",
    code: "{\n  \"name\": \"My App\",\n  \"port\": 8000,\n  \"healthcheckPath\": \"/health\",\n  \"services\": [{ \"type\": \"postgres\", \"extensions\": [\"vector\"] }],\n  \"env\": [{ \"key\": \"JWT_SECRET\", \"secret\": true, \"generate\": \"secret\" }]\n}",
    cards: [
      ["Two formats, one filename", "This page documents the template manifest Syncbay reads when deploying a repository. The syncbay CLI's init/validate commands use a richer shape (version/project/services/databases). Both parsers accept either shape and convert, so a CLI-generated syncbay.json deploys and a template manifest validates in the CLI.", "Conversion uses the first CLI service and maps its databases (MySQL cannot be declared in a template manifest) and env defaults; fields with no equivalent (scaling, regions, storage) are ignored on deploy."],
      ["Variable resolution", "For each env entry: your typed value wins, then a generated secret, then the default; a required entry with none of those is reported missing and nothing is created.", "Keys not declared in the manifest are ignored. Retrying a template deploy reuses the service, databases and generated secrets from the first attempt."],
    ],
    tables: [
      { title: "Top-level fields", head: ["Field", "Type", "Default", "Rules"], rows: [
        ["name", "string", "—", "Up to 120 characters"],
        ["description", "string", "—", "Up to 500 characters"],
        ["port", "integer", "stack/service default", "1–65535"],
        ["healthcheckPath", "string", "/health", "Absolute path, up to 200 characters, no query string"],
        ["services", "array", "[]", "Up to 6 entries"],
        ["env", "array", "[]", "Up to 60 entries"],
      ]},
      { title: "services[] entries", head: ["Field", "Type", "Default", "Rules"], rows: [
        ["type", "enum (required)", "—", "postgres | redis | valkey (MySQL cannot be declared yet)"],
        ["env", "string", "DATABASE_URL / REDIS_URL", "Valid env-var name; must not collide with an env entry or another service"],
        ["extensions", "array", "—", "Only \"vector\" (pgvector); postgres only"],
      ]},
      { title: "env[] entries", head: ["Field", "Type", "Default", "Rules"], rows: [
        ["key", "string (required)", "—", "Valid env-var name; duplicates rejected"],
        ["description", "string", "—", "Up to 300 characters; shown in the deploy form"],
        ["default", "string", "—", "Fills the value when left blank"],
        ["required", "boolean", "false", "Blank with no default/generate is reported missing"],
        ["secret", "boolean", "false", "Masked in console and logs"],
        ["generate", "\"secret\"", "—", "Server generates a random 32-byte hex value; implies secret; a typed value wins"],
      ]},
    ],
  },
  "api-auth": {
    eyebrow: "Developers / API",
    title: "API authentication",
    intro: "REST API tokens are created in the dashboard, belong to one workspace, and are shown once — Syncbay stores only a hash. Send the token as a Bearer header on every /api/v1 request except the public OpenAPI document.",
    code: "curl -H \"Authorization: Bearer $SYNCBAY_API_TOKEN\" \\\n  https://www.syncbay.app/api/v1/projects",
    cards: [
      ["Scopes", "READ_ONLY reads everything. DEPLOY_ONLY also creates services and triggers deployments. FULL_ACCESS also creates projects and databases.", "Any active token can read; writes check the scope per endpoint and answer 403 when it is too narrow."],
      ["CI guidance", "Use a deploy-only token in CI, stored as a repository secret — never a full-access token.", "Poll GET /deployments?serviceId=… for status; a 202 means queued, not live."],
      ["Revocation", "Revoke a token in the dashboard and it stops working immediately. Viewers cannot create tokens.", "Missing, invalid or revoked tokens answer 401."],
    ],
    tables: [
      { title: "Public API routes", head: ["Route", "Scope", "Notes"], rows: [
        ["GET /projects", "any token", "Workspace and its projects, newest first"],
        ["POST /projects", "full access", "201; duplicate name answers 409 with existingProjectId"],
        ["GET /services?projectId=", "any token", "Services with latest deployment and domains"],
        ["POST /services", "deploy-only+", "201; plan service limit answers 403"],
        ["GET /deployments?serviceId=", "any token", "Latest 20 deployments"],
        ["POST /deployments", "deploy-only+", "202 queued; 412 when no runner is configured"],
        ["GET /databases", "any token", "No connection URLs in list responses"],
        ["POST /databases", "full access", "201; provisions synchronously and injects URL variables"],
        ["GET /openapi.json", "public", "OpenAPI 3.1 document"],
      ]},
    ],
  },
  plans: {
    eyebrow: "Operate / Billing",
    title: "Plans & limits",
    intro: "A subscription plan sets your workspace limits and includes monthly compute credits; usage above those credits is billed from the rate card on /pricing. Limits are enforced when you create services, invite members, or add custom domains.",
    cards: [
      ["How limits bite", "Creating a service beyond the plan limit, inviting beyond the member limit (pending invites count), or adding a custom domain on Free/Hobby is refused with an explanation.", "Upgrade in Dashboard → Usage & Billing to raise limits."],
      ["When a subscription lapses", "Paid limits apply while the subscription is active, trialing or past due; otherwise the workspace falls back to Free limits.", "Existing services keep their data; new creation is what limits block."],
      ["Credits", "Paid plans include the same dollar amount in monthly credits, applied to metered usage before any card charge. Prepaid top-ups add to the same balance.", "See Usage & billing for metering, caps and invoices."],
    ],
    tables: [
      { title: "Plans", head: ["Plan", "Price", "Included credits", "Services", "Members", "Custom domains"], rows: [
        ["Free", "$0", "$0", "1", "1", "No"],
        ["Hobby", "$5/mo", "$5", "5", "1", "No"],
        ["Pro", "$15/mo", "$15", "20", "5", "Yes"],
        ["Max", "$50/mo", "$50", "50", "15", "Yes"],
        ["Team", "$100/mo", "$100", "Unlimited", "Unlimited", "Yes"],
        ["Enterprise", "Custom", "Custom", "Custom", "Custom", "Yes"],
      ]},
      { title: "Rate card (see /pricing for the estimator)", head: ["Resource", "Rate", "Status"], rows: [
        ["Compute", "$0.00002 / vCPU-second", "Metered"],
        ["Memory", "$0.005 / GiB-hour", "Metered"],
        ["Network egress", "$0.09 / GB", "Metered"],
        ["Disk", "$0.0001 / GB-hour", "Published, not metered yet"],
        ["Database storage", "$0.02 / GB", "Published, not metered yet"],
        ["Bucket storage", "$0.015 / GB", "Published, not metered yet"],
      ]},
    ],
  },
};

const fallbackContent = (topic: (typeof topics)[number]) => ({
  eyebrow: `${topic.group} / Reference`,
  title: topic.title,
  intro: topic.description + ".",
  cards: [] as [string, string, string][],
});

export default function DocsPage() {
  const [activeId, setActiveId] = useState("overview");
  const [query, setQuery] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const activeTopic = topics.find((topic) => topic.id === activeId) ?? topics[0];
  const page = content[activeId] ?? fallbackContent(activeTopic);
  const results = useMemo(() => topics.filter((topic) => `${topic.title} ${topic.description} ${topic.group}`.toLowerCase().includes(query.toLowerCase())), [query]);

  const navigate = (id: string) => {
    setActiveId(id);
    setMobileOpen(false);
    window.history.replaceState(null, "", `/docs#${id}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="docs-page">
      <LandingNav />
      <div className="docs-layout">
        <aside className={`docs-sidebar ${mobileOpen ? "is-open" : ""}`}>
          <div className="docs-search"><label htmlFor="docs-search">Search docs</label><input id="docs-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search services, API, builds..." /></div>
          {query ? <div className="docs-results">{results.map((topic) => <button key={topic.id} type="button" onClick={() => navigate(topic.id)}><strong>{topic.title}</strong><span>{topic.group}</span></button>)}{results.length === 0 && <p>No matching guides.</p>}</div> : sections.map((section) => <div className="docs-nav-group" key={section.group}><p>{section.group}</p>{section.items.map(([id, title]) => <button key={id} type="button" className={id === activeId ? "is-active" : ""} onClick={() => navigate(id)}>{title}</button>)}</div>)}
          <div className="docs-sidebar-footer"><span>API</span><a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI spec ↗</a><span>Questions</span><a href="mailto:support@syncbay.app">support@syncbay.app ↗</a></div>
        </aside>
        <main id="main-content" className="docs-main">
          <button type="button" onClick={() => setMobileOpen(!mobileOpen)} className="docs-mobile-button" style={{marginBottom:"16px"}}>☰ Docs menu</button><div className="docs-breadcrumb">Docs <span>/</span> {page.eyebrow.split(" / ")[0]} <span>/</span> {page.title}</div>
          <article className="docs-article">
            <div className="docs-article-heading"><div><p className="docs-eyebrow">{page.eyebrow}</p><h1>{page.title}</h1><p className="docs-intro">{page.intro}</p></div><button type="button" className="docs-copy-link" onClick={() => navigator.clipboard?.writeText(window.location.href)}>Copy link</button></div>
            <div className="docs-pills"><span>Syncbay platform</span><span>{page.eyebrow.split(" / ")[0]}</span></div>
            <div className="docs-cards">{page.cards.map(([title, description, detail]) => <section className="docs-card" key={title}><h2>{title}</h2><p>{description}</p><small>{detail}</small></section>)}</div>
            {page.tables?.map((table) => <section className="docs-detail" key={table.title}><h2>{table.title}</h2><div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}><thead><tr>{table.head.map((h) => <th key={h} style={{ textAlign: "left", padding: "8px 10px", borderBottom: "1px solid rgba(6,182,212,0.35)" }}>{h}</th>)}</tr></thead><tbody>{table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j} style={{ padding: "8px 10px", borderBottom: "1px solid rgba(148,163,184,0.15)", verticalAlign: "top" }}>{cell}</td>)}</tr>)}</tbody></table></div></section>)}
            {page.code && <div className="docs-code"><div><span>Terminal</span><button type="button" onClick={() => navigator.clipboard?.writeText(page.code ?? "")}>Copy</button></div><pre><code>{page.code}</code></pre></div>}
            <section className="docs-detail"><h2>Details and recommended practice</h2><p>Open a pull request to try a change in a preview environment, check its health and logs, then merge to deploy. Keep secrets in service variables, give automation the narrowest API token scope it needs, and keep an earlier deployment to roll back to.</p><h3>Common workflow</h3><ol><li>Create or select the project and environment.</li><li>Set the repository, branch, port, variables and health check.</li><li>Deploy and follow the build output, live logs and metrics.</li><li>Roll back, restart or pause from the dashboard; trigger deploys from GitHub or the API.</li></ol><h3>Related references</h3><div className="docs-related">{topics.filter((topic) => topic.id !== activeId).slice(0, 4).map((topic) => <button key={topic.id} type="button" onClick={() => navigate(topic.id)}>{topic.title}<span>Read guide →</span></button>)}</div></section>
          </article>
          <footer className="docs-footer"><span>© {new Date().getFullYear()} MSNS-DEV</span><span>Built in Pakistan.</span><Link href="/">Back to syncbay.app</Link></footer>
        </main>
      </div>
      <LandingFooter />
    </div>
  );
}


