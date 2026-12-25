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
