/**
 * Shared deployment/service status presentation.
 *
 * A service is only ACTIVE when its latest deployment is ACTIVE (or a
 * previous deployment is still serving while a newer one builds/fails).
 * Never fabricate ACTIVE from `!isPaused`: a service that has never
 * deployed, is still deploying, or whose deployment failed must say so.
 */

export type DeploymentStatusLike =
  | "QUEUED"
  | "BUILDING"
  | "DEPLOYING"
  | "ACTIVE"
  | "SUCCESS"
  | "SUCCEEDED"
  | "FAILED"
  | "CRASHED"
  | "CANCELLED"
  | "SUPERSEDED"
  | string;

export interface StatusPresentation {
  label: string;
  badgeClass: string;
  dotClass: string;
}

const ACTIVE_LIKE = new Set(["ACTIVE", "SUCCESS", "SUCCEEDED"]);
const IN_PROGRESS = new Set(["QUEUED", "BUILDING", "DEPLOYING"]);

export function deploymentStatus(status: DeploymentStatusLike | null | undefined): StatusPresentation {
  switch ((status ?? "").toUpperCase()) {
    case "ACTIVE":
    case "SUCCESS":
    case "SUCCEEDED":
      return { label: "ACTIVE", badgeClass: "badge-active", dotClass: "status-dot-active" };
    case "BUILDING":
      return { label: "BUILDING", badgeClass: "badge-building", dotClass: "status-dot-building" };
    case "DEPLOYING":
      return { label: "DEPLOYING", badgeClass: "badge-building", dotClass: "status-dot-building" };
    case "QUEUED":
      return { label: "QUEUED", badgeClass: "badge-queued", dotClass: "status-dot-queued" };
    case "FAILED":
      return { label: "FAILED", badgeClass: "badge-failed", dotClass: "status-dot-failed" };
    case "CRASHED":
      return { label: "CRASHED", badgeClass: "badge-crashed", dotClass: "status-dot-crashed" };
    case "CANCELLED":
      return { label: "CANCELLED", badgeClass: "badge-queued", dotClass: "status-dot-queued" };
    case "SUPERSEDED":
      return { label: "SUPERSEDED", badgeClass: "badge-secondary", dotClass: "status-dot-queued" };
    default:
      return { label: (status || "UNKNOWN").toUpperCase(), badgeClass: "badge-queued", dotClass: "status-dot-queued" };
  }
}

export function serviceStatus(service: {
  isPaused?: boolean | null;
  deployments?: Array<{ status?: DeploymentStatusLike | null }> | null;
}): StatusPresentation {
  if (service.isPaused) {
    return { label: "SLEEPING", badgeClass: "badge-sleeping", dotClass: "status-dot-sleeping" };
  }
  const deployments = service.deployments ?? [];
  if (deployments.length === 0) {
    return { label: "NOT DEPLOYED", badgeClass: "badge-queued", dotClass: "status-dot-queued" };
  }
  const latest = (deployments[0]?.status ?? "").toUpperCase();
  const hasServing = deployments.some((d) => ACTIVE_LIKE.has((d.status ?? "").toUpperCase()));
  if (IN_PROGRESS.has(latest) && hasServing) {
    // Previous version still serving while the new one rolls out.
    return { label: `${latest} · LIVE`, badgeClass: "badge-building", dotClass: "status-dot-building" };
  }
  if ((latest === "FAILED" || latest === "CRASHED" || latest === "CANCELLED") && hasServing) {
    return { label: `${latest} · LIVE`, badgeClass: "badge-failed", dotClass: "status-dot-failed" };
  }
  return deploymentStatus(latest);
}

export interface DeploymentLike {
  status?: DeploymentStatusLike | null;
  createdAt?: string | Date | null;
  startedAt?: string | Date | null;
  completedAt?: string | Date | null;
  errorMessage?: string | null;
}

export interface DeploymentLogLike {
  message?: string | null;
  timestamp?: string | Date | null;
}

export interface LatestDeploymentAction {
  /** Human-readable description of the most recent known activity. */
  label: string;
  /** When that activity happened, if a trustworthy timestamp exists. */
  at: Date | null;
  source: "log" | "error" | "status";
}

export function isDeploymentInProgress(
  status: DeploymentStatusLike | null | undefined
): boolean {
  return IN_PROGRESS.has((status ?? "").toUpperCase());
}

/** Local wall-clock time as HH:MM:SS (24-hour, zero-padded). */
export function formatClockTime(
  value: string | Date | number | null | undefined
): string {
  if (value == null) return "--:--:--";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function toValidDate(value: string | Date | null | undefined): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function cleanActionText(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > 180 ? `${collapsed.slice(0, 177)}…` : collapsed;
}

const STATUS_ACTION: Record<string, string> = {
  QUEUED: "Queued — waiting for a runner",
  BUILDING: "Building the deployment",
  DEPLOYING: "Deploying the built artifact",
  ACTIVE: "Deployment is live",
  SUCCESS: "Deployment succeeded",
  SUCCEEDED: "Deployment succeeded",
  FAILED: "Deployment failed",
  CRASHED: "Deployment crashed",
  CANCELLED: "Deployment was cancelled",
  SUPERSEDED: "Superseded by a newer deployment",
};

/**
 * The latest known activity for a deployment: the newest log line when logs
 * are available, otherwise the recorded error, otherwise a description
 * derived from the status and its timestamps. Never invents activity that
 * the payload does not support.
 */
export function latestDeploymentAction(
  deployment: DeploymentLike,
  logs?: DeploymentLogLike[] | null
): LatestDeploymentAction {
  let newest: { label: string; at: Date } | null = null;
  for (const log of logs ?? []) {
    const message = log?.message?.trim();
    const at = toValidDate(log?.timestamp);
    if (!message || !at) continue;
    if (!newest || at.getTime() >= newest.at.getTime()) {
      newest = { label: cleanActionText(message), at };
    }
  }
  if (newest) return { ...newest, source: "log" };

  const terminalAt =
    toValidDate(deployment.completedAt) ??
    toValidDate(deployment.startedAt) ??
    toValidDate(deployment.createdAt);

  const error = deployment.errorMessage?.trim();
  if (error) {
    return { label: cleanActionText(error), at: terminalAt, source: "error" };
  }

  const status = (deployment.status ?? "").toUpperCase();
  const at = isDeploymentInProgress(status)
    ? toValidDate(deployment.startedAt) ?? toValidDate(deployment.createdAt)
    : terminalAt;
  return {
    label: STATUS_ACTION[status] ?? "No activity recorded yet",
    at,
    source: "status",
  };
}
