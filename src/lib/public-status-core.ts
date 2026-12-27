
/**
 * Public platform status: honest, allowlisted, cached.
 *
 * Every component is backed by a named live/recorded signal or labelled
 * "not_monitored". We deliberately publish no uptime percentage and no
 * incident history: probe history is not recorded in a form that would make
 * those numbers honest, and individual customer app crashes are not platform
 * incidents. The payload contains no ids, hostnames, versions, error text or
 * exact customer counts.
 */

export type ComponentState =
  | "operational"
  | "degraded"
  | "outage"
  | "unknown"
  | "not_monitored";

export interface PublicStatusComponent {
  id:
    | "control-plane"
    | "control-db"
    | "runner"
    | "app-health"
    | "ingress"
    | "managed-databases"
    | "scheduled-jobs"
    | "vercel-edge";
  label: string;
  state: ComponentState;
  detail: string;
}

/**
 * Interim external status page (Instatus), hosted off the control plane so it
 * can stay reachable during a control-plane outage. Monitor configuration on
 * that page is operator-verified separately; see
 * docs/operations/status-and-sentry-phase-a.md. This URL is not a claim that
 * any external monitor is currently polling us.
 */
export const EXTERNAL_STATUS_URL = "https://syncbay.instatus.com";

export interface PublicStatus {
  checkedAt: string;
  overall: "operational" | "degraded" | "outage" | "partial";
  /** Interim external status page (Instatus); see EXTERNAL_STATUS_URL. */
  externalStatusUrl: string;
  components: PublicStatusComponent[];
}

export interface StatusSignals {
  dbOk: boolean | null;
  runnerStatus: "online" | "offline" | "timeout" | "not_configured" | null;
  tunnelStatus: string | null;
  /** Minutes since the newest app-health probe; null when no probes exist. */
  appProbeAgeMinutes: number | null;
  /** Bucketed count of ACTIVE deployments currently failing probes. */
  failingApps: "none" | "some" | "many" | null;
  /** True when a managed database is recorded UNHEALTHY/FAILED. */
  managedDbRecordedFailure: boolean | null;
}

export function buildPublicStatus(signals: StatusSignals, checkedAt: Date): PublicStatus {
  const components: PublicStatusComponent[] = [
    {
      id: "control-plane",
      label: "Dashboard & API",
      state: signals.dbOk === false ? "degraded" : "operational",
      detail: "The control plane that serves the dashboard, API and this page.",
    },
    {
      id: "control-db",
      label: "Control-plane database",
      state: signals.dbOk === null ? "unknown" : signals.dbOk ? "operational" : "outage",
      detail: "Platform data store connectivity, checked live.",
    },
    {
      id: "runner",
      label: "Syncbay runner (builds & app runtime)",
      state:
        signals.runnerStatus === "online"
          ? "operational"
          : signals.runnerStatus === "offline" || signals.runnerStatus === "timeout"
            ? "outage"
            : "unknown",
      detail:
        signals.runnerStatus === "not_configured" || signals.runnerStatus === null
          ? "Not checked from the control plane in the current runner mode. Apps on your own servers aren't covered here."
          : "The Syncbay-operated runner. Apps on your own servers aren't covered here.",
    },
    {
      id: "app-health",
      label: "App health checks",
      state:
        signals.appProbeAgeMinutes === null || signals.appProbeAgeMinutes > 5
          ? "unknown"
          : signals.failingApps && signals.failingApps !== "none"
            ? "degraded"
            : "operational",
      detail:
        signals.appProbeAgeMinutes === null || signals.appProbeAgeMinutes > 5
          ? "No recent probe results. Checks pause while the runner is unreachable."
          : "We probe running apps every minute and restart ones that stop answering. Degraded here means some apps are failing checks — often the app itself, not the platform.",
    },
    {
      id: "ingress",
      label: "Ingress (Cloudflare Tunnel)",
      state:
        signals.tunnelStatus === "RUNNING"
          ? "operational"
          : signals.tunnelStatus === "RECONNECTING" ||
              signals.tunnelStatus === "DEGRADED" ||
              signals.tunnelStatus === "STARTING"
            ? "degraded"
            : signals.tunnelStatus === "ERROR" || signals.tunnelStatus === "STOPPED"
              ? "outage"
              : "unknown",
      detail: "Tunnel from Cloudflare to the Syncbay runner, as reported by the runner.",
    },
    {
      id: "managed-databases",
      label: "Managed databases",
      state: signals.managedDbRecordedFailure ? "degraded" : "not_monitored",
      detail: signals.managedDbRecordedFailure
        ? "A managed database is recorded unhealthy or failed in the dashboard. Based on last recorded checks, not continuous monitoring."
        : "Based on the last recorded checks in the dashboard, not continuous monitoring.",
    },
    {
      id: "scheduled-jobs",
      label: "Scheduled jobs",
      state: "not_monitored",
      detail: "Platform cron and sweep jobs are not independently monitored yet.",
    },
    {
      id: "vercel-edge",
      label: "Vercel DNS & edge",
      state: "not_monitored",
      detail: "See Vercel's own status page for DNS and edge incidents. Cloudflare is used for R2 storage and tunnels only where configured.",
    },
  ];

  const monitored = components.filter(
    (c) => c.state !== "not_monitored" || c.id === "managed-databases",
  );
  const overall: PublicStatus["overall"] = monitored.some((c) => c.state === "outage")
    ? "outage"
    : monitored.some((c) => c.state === "degraded")
      ? "degraded"
      : monitored.some((c) => c.state === "unknown")
        ? "partial"
        : "operational";

  return { checkedAt: checkedAt.toISOString(), overall, externalStatusUrl: EXTERNAL_STATUS_URL, components };
}

