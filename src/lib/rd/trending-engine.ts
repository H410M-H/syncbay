/**
 * Syncbay PaaS — R&D Strategies & Weekly Trending Features Engine
 * Tracks weekly version drops, developer tech stack trends, and enterprise roadmap demands.
 */

import { listTemplates, type CatalogTemplate } from "@/lib/templates/catalog";

export interface WeeklyVersionDrop {
  version: string;
  codename: string;
  headline: string;
  features: string[];
  /** What a customer can see or do because of this release. */
  outcome: string;
  status: "RELEASED" | "UPCOMING" | "IN_RESEARCH";
}

export interface RDStrategyInsight {
  id: string;
  pillar: "SPEED" | "TRENDING_TECH" | "ENTERPRISE_DEMAND" | "AI_AUTOMATION";
  title: string;
  strategicRationale: string;
  implementationStatus: "ACTIVE" | "PLANNED" | "EVALUATING";
}

// ─── 1. Release history (mirrors ROADMAP.md) ────────────────────────────────

const WEEKLY_DROPS: WeeklyVersionDrop[] = [
  {
    version: "v1.1",
    codename: "Backend De-Mocked",
    headline: "Real deploys, logs, metrics, billing and data services",
    features: [
      "Health-checked deploys; pause, delete, restart and rollback that really stop and start instances",
      "Persistent deployment logs, runner CPU/memory metrics, hourly usage metering and spending caps",
      "DNS-verified custom domains; Stripe cards, top-ups and invoices without card data on Syncbay (historical — billing has since moved to Polar only)",
      "Cloudflare R2 buckets, cron jobs, WAF rules and canary routing; Query Studio read-only by default (buckets and Query Studio currently unavailable until platform R2 configuration and the runner update are verified)",
    ],
    outcome: "Every dashboard action maps to a real operation on the runner, Cloudflare or Stripe (at the time; billing is now Polar only)",
    status: "RELEASED",
  },
  {
    version: "v1.2",
    codename: "Operations",
    headline: "Runner preflight, project actions and traffic analytics",
    features: [
      "Clear errors when the runner is not configured, before anything is created",
      "Redeploy, pause, resume, rename and delete a whole project",
      "Per-deployment request counters; canary rollback uses real 5xx data",
      "Secrets redacted from build and runtime logs",
    ],
    outcome: "Live dashboard analytics from recorded traffic, not sample data",
    status: "RELEASED",
  },
  {
    version: "v1.3",
    codename: "Availability",
    headline: "Always-on by default and zero-downtime deploys",
    features: [
      "Services stay running unless you turn on scale-to-zero",
      "The live version keeps serving while a new one builds, and after a failed release",
      "120-second start-up window with crash output and detection of the port your app really uses",
      "At most 2 builds at once per runner; readable build failures",
    ],
    outcome: "A bad release no longer takes a working service down",
    status: "RELEASED",
  },
  {
    version: "v1.4",
    codename: "Staff Console & Security",
    headline: "Moderation, abuse reports and security fixes",
    features: [
      "Syncbay session cookies stripped from traffic forwarded to customer apps",
      "Staff console with reason-gated actions and an append-only staff audit log",
      "Public abuse reports at /report-abuse",
    ],
    outcome: "Customer apps never see Syncbay session cookies",
    status: "RELEASED",
  },
  {
    version: "v1.5",
    codename: "Keep Apps Up, Build Any Stack",
    headline: "Health monitor, stack templates and the Data view",
    features: [
      "Live apps probed every minute and restarted after two failed probes",
      "Generated Dockerfiles for Node/Next.js, static SPAs, Python, Go, Rust, PHP, Java, Ruby, Deno and Bun",
      "Data view: test connections and browse databases, buckets and volumes",
      "Runner auto-updater (status via runner health)",
    ],
    outcome: "Most repositories deploy without writing a Dockerfile",
    status: "RELEASED",
  },
  {
    version: "v1.6",
    codename: "Runner HA",
    headline: "Runner high availability and health alerts",
    features: [
      "Runner HA with two ECS instances behind a Caddy TLS proxy (historical — superseded; apps currently run on a single runner host)",
      "Health monitor email alerts when a service is auto-healed",
      "Build builder and detected stack shown in deployment details",
    ],
    outcome: "At the time, a single runner host was no longer the only place apps could run; today apps run on a single runner host and HA is planned",
    status: "RELEASED",
  },
  {
    version: "v1.7",
    codename: "Security & Data Safety",
    headline: "Env encryption, network isolation and database backups",
    features: [
      "Environment variable values encrypted at rest (AES-256-GCM)",
      "Per-service Docker networks, so tenants on one runner cannot reach each other",
      "On-demand database backups to Cloudflare R2 (currently unavailable until platform R2 configuration is verified)",
    ],
    outcome: "Secrets and tenant traffic are isolated; database backups are on-demand and currently unavailable until platform R2 configuration is verified",
    status: "RELEASED",
  },
  {
    version: "v1.8",
    codename: "ECS Runners",
    headline: "ECS runner migration and CodeBuild pipeline",
    features: [
      "Runners migrated to ECS tasks on dedicated EC2 hosts (historical — CDK/ECS migration superseded; current runner is single-host Compose + Caddy)",
      "CodeBuild pipeline for the runner image, with the infrastructure defined in CDK",
    ],
    outcome: "Runner infrastructure was defined in CDK at the time; the current single-host Compose + Caddy runner is the supported deployment",
    status: "RELEASED",
  },
  {
    version: "v1.9",
    codename: "Runner TLS",
    headline: "Caddy TLS proxy for the runner endpoint",
    features: [
      "runner.syncbay.app served over HTTPS with a Let's Encrypt certificate via Caddy",
    ],
    outcome: "Control-plane-to-runner traffic uses valid public TLS",
    status: "RELEASED",
  },
  {
    version: "v2.0",
    codename: "Global Accelerator",
    headline: "NLB and Global Accelerator for runner ingress",
    features: [
      "Network Load Balancer in front of the ECS runner instances (historical — superseded; current ingress is Caddy on a single runner host)",
      "AWS Global Accelerator in front of the NLB; CDK stack deployed (historical — no longer the current ingress path)",
    ],
    outcome: "At the time, runner ingress had a managed front door; today ingress is Caddy TLS on a single runner host",
    status: "RELEASED",
  },
  {
    version: "v2.1",
    codename: "Security Hardening",
    headline: "Security headers, www primary and Google OAuth",
    features: [
      "Security headers and CSP across the control plane",
      "www.syncbay.app as the primary host; Google OAuth sign-in live",
    ],
    outcome: "Sign-in and browser security posture tightened",
    status: "RELEASED",
  },
  {
    version: "v2.2",
    codename: "Health Probes & Customers",
    headline: "Health probe fix and staff Customers tab",
    features: [
      "Health probing retries longer and tries both /health and /, so heavy cold starts are not failed early",
      "Staff console Customers tab for support and moderation",
    ],
    outcome: "Slow-starting apps get a fair health check",
    status: "RELEASED",
  },
  {
    version: "Next",
    codename: "Planned",
    headline: "More runners, volume snapshots and queue mode",
    features: [
      "Several runners per workspace, with placement and capacity reporting",
      "Volume size enforcement and volume snapshots",
      "Queue-mode runners: control plane queues jobs and runners pull and claim them",
      "Encrypt database credentials at rest",
    ],
    outcome: "Planned work; not available yet",
    status: "UPCOMING",
  },
];

// ─── 3. Product principles ──────────────────────────────────────────────────

const STRATEGIC_INSIGHTS: RDStrategyInsight[] = [
  {
    id: "strat_speed",
    pillar: "SPEED",
    title: "Rollback Without Waiting",
    strategicRationale:
      "Rolling back revives the earlier instance from its kept launch spec when the runner still has it, and otherwise redeploys that build — no new commit needed.",
    implementationStatus: "ACTIVE",
  },
  {
    id: "strat_trending_tech",
    pillar: "TRENDING_TECH",
    title: "Long-Running Containers for AI Apps",
    strategicRationale:
      "Services are ordinary always-on containers, so streaming responses (SSE, WebSockets) and long LLM calls are not cut short by a function timeout. pgvector and Valkey are available as managed services.",
    implementationStatus: "ACTIVE",
  },
  {
    id: "strat_enterprise",
    pillar: "ENTERPRISE_DEMAND",
    title: "No Per-Seat Fees",
    strategicRationale:
      "Billing is usage only — compute, memory and egress from one rate card — so inviting a teammate to read logs or review a preview costs nothing.",
    implementationStatus: "ACTIVE",
  },
  {
    id: "strat_ai_automation",
    pillar: "AI_AUTOMATION",
    title: "Rule-Based Deploy Diagnostics",
    strategicRationale:
      "Heuristics read a failed deployment's logs and suggest likely fixes (missing variables, lockfile or build-script problems). They only suggest; nothing is changed automatically.",
    implementationStatus: "ACTIVE",
  },
];

// In-memory store for community feature votes (per server instance; resets on restart).
const featureVotesStore: Map<string, number> = new Map([
  ["Several runners per workspace", 0],
  ["Volume snapshots", 0],
  ["Alerts when a service is auto-restarted", 0],
]);

export function getWeeklyVersionDrops(): WeeklyVersionDrop[] {
  return WEEKLY_DROPS;
}

/** Developer stacks Syncbay ships templates for: the template catalog (templates/index.json). */
export function getTrendingStacks(category?: string): CatalogTemplate[] {
  return listTemplates(category);
}

export function getStrategicInsights(): RDStrategyInsight[] {
  return STRATEGIC_INSIGHTS;
}

export function getFeatureVotes(): { feature: string; votes: number }[] {
  return Array.from(featureVotesStore.entries()).map(([feature, votes]) => ({
    feature,
    votes,
  }));
}

/** Per-user vote dedupe (in-memory, keyed by `${voterId}\u0000${feature}`). */
const featureVoters: Set<string> = new Set();

export function voteForFeature(
  feature: string,
  voterId?: string
): { feature: string; totalVotes: number; alreadyVoted?: boolean } {
  const current = featureVotesStore.get(feature) || 0;
  if (voterId) {
    const key = `${voterId}\u0000${feature}`;
    if (featureVoters.has(key)) {
      return { feature, totalVotes: current, alreadyVoted: true };
    }
    featureVoters.add(key);
  }
  const updated = current + 1;
  featureVotesStore.set(feature, updated);
  return { feature, totalVotes: updated };
}
