"use client";

import { useEffect, useState } from "react";
import {
  deploymentStatus,
  formatClockTime,
  isDeploymentInProgress,
  latestDeploymentAction,
  type DeploymentLike,
  type DeploymentLogLike,
} from "@/lib/status";

/**
 * Status badge with a clock beside it and the latest known action underneath.
 *
 * While the deployment is in progress the clock is the live local time,
 * ticking every second. Once it reaches a terminal state the clock freezes
 * on the event time (latest log line, completion, or creation). The time is
 * only rendered after mount so server and client timezones cannot disagree
 * during hydration.
 */
export function DeploymentStatus({
  deployment,
  logs,
  badgeFontSize,
  showLatestAction = true,
}: {
  deployment: DeploymentLike;
  logs?: DeploymentLogLike[] | null;
  badgeFontSize?: string;
  showLatestAction?: boolean;
}) {
  const inProgress = isDeploymentInProgress(deployment.status);
  const action = latestDeploymentAction(deployment, logs);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    if (!inProgress) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [inProgress]);

  const clockDate = inProgress ? now : now ? action.at : null;
  const presentation = deploymentStatus(deployment.status);

  return (
    <span
      style={{
        display: "inline-flex",
        flexDirection: "column",
        gap: "4px",
        maxWidth: "min(340px, 78vw)",
        minWidth: 0,
        verticalAlign: "middle",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "8px",
          flexWrap: "wrap",
          minWidth: 0,
        }}
      >
        <span
          className={`badge ${presentation.badgeClass}`}
          style={badgeFontSize ? { fontSize: badgeFontSize } : undefined}
        >
          {presentation.label}
        </span>
        <time
          dateTime={clockDate ? clockDate.toISOString() : undefined}
          aria-label={
            inProgress
              ? `Current time ${formatClockTime(clockDate)}`
              : `Last activity at ${formatClockTime(clockDate)}`
          }
          title={inProgress ? "Current time" : "Time of latest activity"}
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.8125rem",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
          }}
        >
          {formatClockTime(clockDate)}
        </time>
      </span>
      {showLatestAction && (
        <span
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.8125rem",
            lineHeight: 1.45,
            overflowWrap: "anywhere",
            wordBreak: "break-word",
          }}
        >
          Latest: {action.label}
        </span>
      )}
    </span>
  );
}
