"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useState, useEffect, useRef, useMemo } from "react";
import { trpc } from "@/lib/trpc-client";
import { primaryServiceHostname } from "@/lib/domains/service-hosts";
import { BackButton } from "@/components/ui/back-button";
import { ActionMenu } from "@/components/ui/action-menu";
import { deploymentStatus } from "@/lib/status";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

const statusClass = (status: string) => deploymentStatus(status).badgeClass;

interface LogEntry {
  id: string;
  deploymentId: string;
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  message: string;
}

export default function DeploymentDetailPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const deploymentId = params.id as string;

  const logContainerRef = useRef<HTMLPreElement>(null);

  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [liveLogs, setLiveLogs] = useState<LogEntry[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [logFilter, setLogFilter] = useState<"all" | "stdout" | "stderr" | "system">("all");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<null | { title: string; description: string; label: string; danger?: boolean; run: () => Promise<void> }>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Queries
  const deploymentQuery = trpc.deployment.byId.useQuery(
    { deploymentId },
    {
      refetchInterval: (data) => {
        const status = data?.state?.data?.status;
        return status === "QUEUED" || status === "BUILDING" || status === "DEPLOYING" ? 2500 : false;
      },
    }
  );

  const isRunning = useMemo(() => {
    const s = deploymentQuery.data?.status;
    return s === "QUEUED" || s === "BUILDING" || s === "DEPLOYING";
  }, [deploymentQuery.data?.status]);

  const logsQuery = trpc.deployment.logs.useQuery(
    { deploymentId },
    {
      refetchInterval: isRunning ? 3000 : false,
    }
  );

  // Mutations
  const redeployMutation = trpc.deployment.redeploy.useMutation();
  const rollbackMutation = trpc.deployment.instantRollback.useMutation();
  const cancelMutation = trpc.deployment.cancel.useMutation();
  const deleteMutation = trpc.deployment.delete.useMutation();

  // Connect to SSE log stream for live streaming
  useEffect(() => {
    if (!deploymentId) return;

    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource(`/api/deployments/${encodeURIComponent(deploymentId)}/logs/stream`);

      eventSource.onmessage = (event) => {
        try {
          if (!event.data || event.data.startsWith(":")) return;
          const parsed = JSON.parse(event.data);
          if (parsed && parsed.message) {
            setLiveLogs((prev) => {
              if (prev.some((l) => l.id === parsed.id || (l.message === parsed.message && l.timestamp === parsed.timestamp))) {
                return prev;
              }
              return [...prev, parsed];
            });
          }
        } catch {
          // ignore non-json keepalives
        }
      };

      eventSource.onerror = () => {
        // SSE will attempt auto-reconnect, fallback polling handles it
      };
    } catch {
      // EventSource fallback to trpc polling
    }

    return () => {
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [deploymentId]);

  // Auto-scroll logs
  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [liveLogs, logsQuery.data, autoScroll]);

  // Merge static query logs with live streamed logs
  const allLogs = useMemo(() => {
    const normalize = (l: any, idx: number): LogEntry => {
      if (typeof l === "string") {
        return {
          id: `log_${idx}`,
          deploymentId,
          timestamp: new Date().toISOString(),
          stream: l.includes("[error]") || l.includes("Error:") ? "stderr" : "stdout",
          message: l,
        };
      }
      return {
        id: l?.id || `log_${idx}`,
        deploymentId: l?.deploymentId || deploymentId,
        timestamp: l?.timestamp || new Date().toISOString(),
        stream: l?.stream || "stdout",
        message: l?.message || String(l || ""),
      };
    };

    const fromQuery = ((logsQuery.data || []) as any[]).map((l, i) => normalize(l, i));
    const combined = [...fromQuery];
    const existingKeys = new Set(fromQuery.map((l) => `${l.timestamp}_${l.message}`));

    for (let i = 0; i < liveLogs.length; i++) {
      const log = normalize(liveLogs[i], fromQuery.length + i);
      const key = `${log.timestamp}_${log.message}`;
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        combined.push(log);
      }
    }

    return combined.sort((a, b) => {
      const timeA = new Date(a.timestamp).getTime() || 0;
      const timeB = new Date(b.timestamp).getTime() || 0;
      return timeA - timeB;
    });
  }, [logsQuery.data, liveLogs, deploymentId]);

  const runAction = async (action: () => Promise<any>, successMessage: string) => {
    setActionBusy(true);
    try {
      const res = await action();
      setNotice(successMessage);
      await deploymentQuery.refetch();
      await logsQuery.refetch();

      // If a new deployment was created from redeploy, offer or navigate to it
      if (res && res.id && res.id !== deploymentId) {
        router.push(`/dashboard/deployments/${res.id}?view=logs`);
      }
    } catch (error: any) {
      setNotice(error?.message || "Action failed");
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteDeployment = async () => {
    setIsDeleting(true);
    try {
      await deleteMutation.mutateAsync({ deploymentId });
      setNotice("Deployment deleted successfully.");
      // Navigate to project console or dashboard
      const projectId = deploymentQuery.data?.service?.environment?.projectId;
      if (projectId) {
        router.push(`/dashboard/projects/${projectId}?tab=deployments`);
      } else {
        router.push("/dashboard");
      }
    } catch (err: any) {
      setIsDeleting(false);
      setNotice(err?.message || "Failed to delete deployment");
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNotice(`${label} copied to clipboard!`);
    } catch {
      setCopiedNotice(`Could not copy ${label} — copy it manually.`);
    }
    setTimeout(() => setCopiedNotice(null), 2500);
  };

  if (deploymentQuery.isLoading) {
    return (
      <main className="dashboard-page">
        <BackButton fallbackUrl="/dashboard" />
        <div className="card" style={{ padding: "40px", textAlign: "center" }}>
          <div className="loading-bar" style={{ width: "160px", margin: "0 auto 16px" }} />
          <p style={{ color: "var(--text-muted)" }}>Loading deployment details…</p>
        </div>
      </main>
    );
  }

  if (deploymentQuery.error || !deploymentQuery.data) {
    return (
      <main className="dashboard-page">
        <BackButton fallbackUrl="/dashboard" />
        <div className="card" style={{ padding: "32px", textAlign: "center" }}>
          <h2 style={{ marginBottom: "8px" }}>Deployment Not Found</h2>
          <p style={{ color: "var(--text-secondary)", marginBottom: "20px" }}>
            The requested deployment could not be found or you lack permission.
          </p>
          <Link href="/dashboard" className="btn btn-primary">
            Back to Dashboard
          </Link>
        </div>
      </main>
    );
  }

  const deployment = deploymentQuery.data;
  const showLogs = searchParams.get("view") === "logs" || true; // Default to showing logs directly
  const activeServiceUrl = deployment.status === "ACTIVE"
    ? `https://${primaryServiceHostname(deployment.service)}`
    : null;

  return (
    <main className="dashboard-page fade-in">
      {/* ── Top Navigation with Back Arrow Button ── */}
      <div style={{ marginBottom: "12px" }}>
        <BackButton fallbackUrl="/dashboard" label="Back to Dashboard" />
      </div>

      {/* ── Page Header & Action Menu ── */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "16px",
          flexWrap: "wrap",
          marginBottom: "20px",
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <h1 style={{ margin: 0, fontSize: "1.75rem", fontWeight: 700 }}>
              Deployment <code style={{ fontSize: "1.35rem" }}>{deployment.id.slice(0, 8)}</code>
            </h1>
            <span className={`badge ${statusClass(deployment.status)}`}>
              {deployment.status}
            </span>
          </div>
          <p style={{ margin: "6px 0 0", color: "var(--text-secondary)", fontSize: "0.875rem" }}>
            Service: <strong>{deployment.service.name}</strong> · Environment: <strong>{deployment.service.environment.name}</strong>
          </p>
        </div>

        {/* ── Dropdown Actions Menu Button ── */}
        <ActionMenu
          label="Deployment actions"
          minWidth={240}
          triggerClassName="btn btn-primary"
          triggerStyle={{ display: "inline-flex", alignItems: "center", gap: "8px", padding: "8px 16px", fontWeight: 600 }}
          trigger={
            <>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="1"></circle>
                <circle cx="19" cy="12" r="1"></circle>
                <circle cx="5" cy="12" r="1"></circle>
              </svg>
              <span>Deployment Actions</span>
              <span style={{ fontSize: "10px", marginLeft: "2px", opacity: 0.8 }} aria-hidden="true">▼</span>
            </>
          }
          items={[
            activeServiceUrl && { key: "live", label: "Open Live Application", icon: "🌐", href: activeServiceUrl, external: true },
            isRunning && {
              key: "cancel",
              label: "Cancel Deployment",
              icon: "🛑",
              danger: true,
              onSelect: () => setConfirmAction({ title: "Cancel this deployment?", description: "The build/deploy will stop. Any currently live version keeps serving.", label: "Cancel deployment", danger: true, run: () => runAction(() => cancelMutation.mutateAsync({ deploymentId }), "Deployment cancelled") }),
            },
            !isRunning && {
              key: "redeploy",
              label: "Redeploy (Fast)",
              icon: "🔄",
              onSelect: () => runAction(() => redeployMutation.mutateAsync({ deploymentId, rebuild: false }), "Redeploy triggered"),
            },
            !isRunning && {
              key: "rebuild",
              label: "Clean Rebuild",
              icon: "⚡",
              onSelect: () => runAction(() => redeployMutation.mutateAsync({ deploymentId, rebuild: true }), "Clean rebuild triggered"),
            },
            !isRunning && deployment.status === "SUPERSEDED" && {
              key: "rollback",
              label: "Roll Back Traffic to This",
              icon: "⏪",
              onSelect: () => setConfirmAction({ title: "Roll back traffic?", description: "Live traffic will switch to this deployment.", label: "Roll back", run: () => runAction(() => rollbackMutation.mutateAsync({ deploymentId }), "Traffic rolled back to this deployment") }),
            },
            { key: "copy-id", label: "Copy Deployment ID", icon: "📋", separatorBefore: true, onSelect: () => copyToClipboard(deployment.id, "Deployment ID") },
            deployment.build?.commitSha && {
              key: "copy-sha",
              label: "Copy Commit SHA",
              icon: "🔀",
              onSelect: () => copyToClipboard(deployment.build!.commitSha!, "Commit SHA"),
            },
            { key: "service", label: "View Service Console", icon: "⚡", separatorBefore: true, href: `/dashboard/services/${deployment.serviceId}` },
            deployment.service?.environment?.projectId && {
              key: "project",
              label: "View Project Deployments",
              icon: "📦",
              href: `/dashboard/projects/${deployment.service.environment.projectId}?tab=deployments`,
            },
            {
              key: "delete",
              label: isDeleting ? "Deleting..." : "Delete Deployment",
              icon: "🗑️",
              danger: true,
              separatorBefore: true,
              disabled: isDeleting,
              onSelect: () => setConfirmAction({ title: "Delete this deployment?", description: "This permanently deletes the deployment record and cannot be undone.", label: "Delete deployment", danger: true, run: handleDeleteDeployment }),
            },
          ]}
        />
      </div>

      {/* Notices */}
      {notice && (
        <div className="card" role="status" style={{ marginBottom: "16px", borderColor: "var(--brand-primary)" }}>
          {notice}
        </div>
      )}
      {copiedNotice && (
        <div className="card" role="status" style={{ marginBottom: "16px", borderColor: "#10b981", color: "#10b981" }}>
          ✔ {copiedNotice}
        </div>
      )}

      {(deployment as any).errorMessage && (
        <div className="card" role="alert" style={{ marginBottom: "16px", borderColor: "var(--status-crashed)", color: "#fca5a5", overflowWrap: "anywhere" }}>
          <strong>Deployment error:</strong> {(deployment as any).errorMessage}
        </div>
      )}

      {/* ── Metadata Summary Card ── */}
      <section className="card" style={{ marginBottom: "20px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "16px" }}>
          <div>
            <small style={{ color: "var(--text-muted)", fontSize: "0.75rem", textTransform: "uppercase" }}>Target Commit</small>
            <div style={{ marginTop: "4px" }}>
              <code>{deployment.build?.commitSha?.slice(0, 7) || "manual"}</code>
            </div>
          </div>
          <div>
            <small style={{ color: "var(--text-muted)", fontSize: "0.75rem", textTransform: "uppercase" }}>Created</small>
            <div style={{ marginTop: "4px", fontSize: "0.875rem" }}>
              {new Date(deployment.createdAt).toLocaleString()}
            </div>
          </div>
          <div>
            <small style={{ color: "var(--text-muted)", fontSize: "0.75rem", textTransform: "uppercase" }}>Triggered By</small>
            <div style={{ marginTop: "4px", fontSize: "0.875rem" }}>
              {deployment.triggeredBy || "Console"}
            </div>
          </div>
          <div>
            <small style={{ color: "var(--text-muted)", fontSize: "0.75rem", textTransform: "uppercase" }}>Runtime Container</small>
            <div style={{ marginTop: "4px" }}>
              <code>{deployment.cfContainerId || (isRunning ? "allocating..." : "idle")}</code>
            </div>
          </div>
        </div>
        <div style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid var(--border-subtle)" }}>
          <p style={{ color: "var(--text-secondary)", margin: 0, fontSize: "0.875rem" }}>
            <strong>Message:</strong> {deployment.build?.commitMessage || "Triggered via console"}
          </p>
        </div>
      </section>

      {/* ── Deployment Details (collapsible) ── */}
      <section className="card" style={{ marginBottom: "20px" }}>
        <button
          type="button"
          onClick={() => setDetailsOpen((v) => !v)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            background: "none",
            border: "none",
            cursor: "pointer",
            color: "var(--text-secondary)",
            fontSize: "0.9375rem",
            fontWeight: 600,
            padding: 0,
            width: "100%",
            textAlign: "left",
          }}
        >
          <span style={{ transition: "transform 0.2s", display: "inline-block", transform: detailsOpen ? "rotate(90deg)" : "rotate(0deg)" }}>▶</span>
          Deployment Details
        </button>
        {detailsOpen && (
          <div style={{ marginTop: "16px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px 24px", fontSize: "0.8375rem" }}>
            <div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Deployment ID</div>
              <code style={{ wordBreak: "break-all" }}>{deployment.id}</code>
            </div>
            <div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Build ID</div>
              <code>{deployment.buildId || "—"}</code>
            </div>
            <div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Status</div>
              <span className={`badge ${statusClass(deployment.status)}`} style={{ fontSize: "0.75rem" }}>{deployment.status}</span>
            </div>
            <div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Created</div>
              <span>{new Date(deployment.createdAt).toISOString()}</span>
            </div>
            {(deployment as any).completedAt && (deployment as any).startedAt && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Duration</div>
                <span>{Math.round((new Date((deployment as any).completedAt).getTime() - new Date((deployment as any).startedAt).getTime()) / 1000)}s</span>
              </div>
            )}
            {deployment.cfContainerId && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Container ID</div>
                <code>{deployment.cfContainerId}</code>
              </div>
            )}
            {(deployment as any).runnerDriver && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Runner Type</div>
                <span>{(deployment as any).runnerDriver}</span>
              </div>
            )}
            {deployment.build?.builder && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Builder</div>
                <code>{deployment.build.builder}</code>
              </div>
            )}
            {deployment.build?.detectedStack && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Stack</div>
                <span>{deployment.build.detectedStack}</span>
              </div>
            )}
            {(deployment as any).exitCode != null && (
              <div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", marginBottom: "3px", textTransform: "uppercase" }}>Exit Code</div>
                <code style={{ color: (deployment as any).exitCode === 0 ? "#22c55e" : "#f87171" }}>{(deployment as any).exitCode}</code>
              </div>
            )}
          </div>
        )}
      </section>

      {/* ── Deployment Logs Section ── */}
      <section className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px",
            marginBottom: "14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Deployment Logs</h2>
            {isRunning && (
              <span className="badge badge-building" style={{ fontSize: "0.6875rem" }}>
                ● Live Streaming
              </span>
            )}
            <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
              ({allLogs.filter((l) => logFilter === "all" || l.stream === logFilter).length} line{allLogs.length === 1 ? "" : "s"})
            </span>
            {/* Stream filter buttons */}
            <div style={{ display: "flex", borderRadius: "6px", overflow: "hidden", border: "1px solid var(--border-subtle)" }}>
              {(["all", "stdout", "stderr", "system"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLogFilter(f)}
                  style={{
                    padding: "3px 10px",
                    fontSize: "0.7rem",
                    border: "none",
                    background: logFilter === f ? "var(--brand-accent, #06b6d4)" : "transparent",
                    color: logFilter === f ? "#000" : "var(--text-muted)",
                    cursor: "pointer",
                    fontWeight: logFilter === f ? 700 : 400,
                  }}
                >
                  {f === "all" ? "All" : f === "stdout" ? "Build" : f === "stderr" ? "Runtime" : "System"}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.75rem", cursor: "pointer", color: "var(--text-secondary)" }}>
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
              />
              Auto-scroll
            </label>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                logsQuery.refetch();
                deploymentQuery.refetch();
              }}
              title="Refresh Logs"
              style={{ fontSize: "0.75rem", padding: "4px 8px" }}
            >
              🔄 Refresh
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                const text = allLogs.map((l) => `[${new Date(l.timestamp).toLocaleTimeString()}] ${l.message}`).join("\n");
                copyToClipboard(text, "Logs");
              }}
              title="Copy All Logs"
              style={{ fontSize: "0.75rem", padding: "4px 8px" }}
            >
              📋 Copy
            </button>
          </div>
        </div>

        {/* ── Log Console Output ── */}
        <pre
          ref={logContainerRef}
          style={{
            minHeight: "260px",
            maxHeight: "580px",
            overflow: "auto",
            padding: "16px",
            borderRadius: "10px",
            background: "rgba(15,15,31,0.16)",
            border: "1px solid rgba(255, 255, 255, 0.08)",
            color: "#e2e8f0",
            fontFamily: "var(--font-mono, 'JetBrains Mono', 'Fira Code', monospace)",
            fontSize: "0.8125rem",
            lineHeight: "1.6",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            margin: 0,
          }}
        >
          {allLogs.filter((l) => logFilter === "all" || l.stream === logFilter).length > 0 ? (
            allLogs.filter((l) => logFilter === "all" || l.stream === logFilter).map((log, idx) => {
              const isError = log.stream === "stderr" || log.message.includes("[error]") || log.message.includes("Error:");
              const isSystem = log.stream === "system" || log.message.startsWith("[syncbay]") || log.message.startsWith("[proxy]") || log.message.startsWith("[deploy]");
              const isHealth = log.message.startsWith("[health]");
              const logKey = log.id || `log_${idx}`;
              const isExpanded = expandedLogId === logKey;

              let color = "#e2e8f0";
              if (isError) color = "#f87171";
              else if (isHealth) color = "#34d399";
              else if (isSystem) color = "#38bdf8";

              return (
                <div
                  key={logKey}
                  onClick={() => setExpandedLogId(isExpanded ? null : logKey)}
                  style={{ display: "flex", flexDirection: "column", gap: "2px", cursor: "pointer", borderRadius: "4px", padding: "1px 4px", background: isExpanded ? "rgba(255,255,255,0.04)" : "transparent" }}
                >
                  <div style={{ display: "flex", gap: "10px", color }}>
                    <span style={{ color: "#64748b", userSelect: "none", flexShrink: 0 }}>
                      [{new Date(log.timestamp).toLocaleTimeString()}]
                    </span>
                    <span>{log.message}</span>
                  </div>
                  {isExpanded && (
                    <div style={{ fontSize: "0.7rem", color: "#64748b", paddingLeft: "10px", paddingBottom: "4px" }}>
                      <span style={{ marginRight: "16px" }}>ts: {log.timestamp}</span>
                      <span>stream: <span style={{ color: isError ? "#f87171" : isSystem ? "#38bdf8" : "#4ade80" }}>{log.stream}</span></span>
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <div style={{ color: "var(--text-muted)", fontStyle: "italic", padding: "16px 0", textAlign: "center" }}>
              <div style={{ marginBottom: "8px" }}>
                {isRunning
                  ? "Connecting to runner agent log stream..."
                  : logsQuery.isLoading
                  ? "Loading deployment logs..."
                  : logFilter !== "all"
                  ? `No ${logFilter === "stdout" ? "build" : logFilter === "stderr" ? "runtime" : "system"} logs recorded.`
                  : "No logs recorded for this deployment yet."}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  logsQuery.refetch();
                  deploymentQuery.refetch();
                }}
                style={{ fontSize: "0.75rem" }}
              >
                🔄 Sync Deployment Logs
              </button>
            </div>
          )}
        </pre>
      </section>
          <ConfirmDialog
        open={!!confirmAction}
        title={confirmAction?.title ?? ""}
        description={confirmAction?.description}
        confirmLabel={confirmAction?.label}
        danger={confirmAction?.danger}
        busy={actionBusy || isDeleting}
        onCancel={() => setConfirmAction(null)}
        onConfirm={async () => { const a = confirmAction; setConfirmAction(null); await a?.run(); }}
      />
</main>
  );
}
