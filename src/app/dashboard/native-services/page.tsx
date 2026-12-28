"use client";

import { useCallback, useEffect, useState } from "react";
import { useDashboard } from "../dashboard-shell";

/**
 * Native Services (N0 foundation): ServiceKeys + ingest quota.
 * The paused state is shown here whenever a monthly hard cap is reached —
 * collection pauses visibly, it is never silently dropped.
 */
interface ServiceKeyRow {
  id: string;
  name: string;
  kind: string;
  keyPrefix: string;
  environment: string;
  allowedOrigins: string[];
  monthlyQuota: number | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
interface BucketUsage {
  bucket: string;
  periodKey: string;
  periodEnd: string;
  usedEvents: number;
  usedBytes: number;
  maxEvents: number;
  maxBytes: number;
  rejectedEvents: number;
  percent: number;
  state: string;
  pausedAt: string | null;
}

export default function NativeServicesPage() {
  const dashboard = useDashboard();
  const workspaceId = dashboard?.currentWorkspace?.id as string | undefined;
  const [keys, setKeys] = useState<ServiceKeyRow[]>([]);
  const [usage, setUsage] = useState<BucketUsage[]>([]);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("SECRET");
  const [origins, setOrigins] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    const res = await fetch(`/api/native-services/keys?workspaceId=${encodeURIComponent(workspaceId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not load native services");
      return;
    }
    setError(null);
    setKeys(data.keys || []);
    setUsage(data.usage || []);
    setPaused(Boolean(data.paused));
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function createKey() {
    if (!workspaceId || busy) return;
    setBusy(true);
    setRawKey(null);
    try {
      const res = await fetch("/api/native-services/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          name: name.trim() || "Service key",
          kind,
          allowedOrigins: origins.split(",").map((o) => o.trim()).filter(Boolean),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create key");
      setRawKey(data.rawKey);
      setNotice("Key created. Copy it now — only its hash is stored, it will not be shown again.");
      setName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create key");
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/native-services/keys/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not revoke key");
      setNotice("Key revoked. Ingest with it now returns 401.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke key");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fade-in" style={{ maxWidth: "1000px", margin: "0 auto", paddingBottom: "40px" }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Native Services</h1>
          <p className="page-subtitle">
            Tenant keys and the ingest gateway for Pulse analytics, Errors and Logs. Events post to{" "}
            <code>POST /api/ingest/events</code> with a service key; payloads are scrubbed of secrets and PII before storage.
          </p>
        </div>
      </div>

      {paused && (
        <div role="alert" className="card" style={{ marginBottom: "20px", borderColor: "rgba(239,68,68,0.5)", background: "rgba(239,68,68,0.10)" }}>
          <strong>Collection paused — monthly quota reached.</strong>{" "}
          Ingest is answering 429 and counting rejections below; nothing is silently dropped. Collection resumes at the
          next period or after a plan upgrade.
        </div>
      )}
      {error && (
        <div role="alert" className="card" style={{ marginBottom: "20px", borderColor: "rgba(239,68,68,0.5)" }}>{error}</div>
      )}
      {notice && <div className="card" style={{ marginBottom: "20px" }}>{notice}</div>}
      {rawKey && (
        <div className="card" style={{ marginBottom: "20px", wordBreak: "break-all" }}>
          <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "6px" }}>New key (shown once)</div>
          <code>{rawKey}</code>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "16px", marginBottom: "24px" }}>
        {usage.map((u) => (
          <div key={u.bucket} className="card">
            <div style={{ fontWeight: 700 }}>{u.bucket} · {u.periodKey}</div>
            <div style={{ fontSize: "1.5rem", fontWeight: 800, margin: "8px 0" }}>
              {u.usedEvents.toLocaleString()} <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>/ {u.maxEvents.toLocaleString()} events</span>
            </div>
            <div style={{ height: "10px", borderRadius: "999px", background: "rgba(15,15,31,0.18)", overflow: "hidden" }}>
              <div style={{ width: `${Math.min(100, u.percent)}%`, height: "100%", background: u.state === "paused" ? "#ef4444" : u.percent >= 80 ? "#f59e0b" : "var(--brand-primary)" }} />
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "8px", lineHeight: 1.6 }}>
              {u.percent}% of monthly cap · {(u.usedBytes / 1024 / 1024).toFixed(1)} MB stored<br />
              State: <strong>{u.state}</strong>
              {u.rejectedEvents > 0 && <> · {u.rejectedEvents.toLocaleString()} rejected while paused</>}
              <br />Resets {new Date(u.periodEnd).toLocaleDateString()}
            </div>
          </div>
        ))}
      </div>

      <div className="card" style={{ marginBottom: "24px" }}>
        <h3 style={{ marginTop: 0 }}>Create a service key</h3>
        <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
          PUBLIC keys ingest analytics from the browser (set an origin allowlist), SECRET keys ingest anything server-side,
          DSN keys ingest errors and logs. Only Owners and Admins can create or revoke keys.
        </p>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input className="input" style={{ flex: "1 1 180px" }} placeholder="Key name" value={name} onChange={(e) => setName(e.target.value)} />
          <select className="input" style={{ width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Key kind">
            <option value="PUBLIC">PUBLIC</option>
            <option value="SECRET">SECRET</option>
            <option value="DSN">DSN</option>
          </select>
          <input className="input" style={{ flex: "2 1 220px" }} placeholder="Allowed origins (public keys, comma-separated)" value={origins} onChange={(e) => setOrigins(e.target.value)} />
          <button type="button" className="btn btn-primary" disabled={busy || !workspaceId} onClick={() => void createKey()}>
            {busy ? "Working…" : "Create key"}
          </button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Service keys</h3>
        {keys.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>No keys yet. Create one above, then post events to /api/ingest/events.</p>
        ) : (
          <div className="table-wrapper">
            <table>
              <thead>
                <tr><th>Name</th><th>Kind</th><th>Key</th><th>Environment</th><th>Last used</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>{k.name}</td>
                    <td>{k.kind}</td>
                    <td><code>{k.keyPrefix}</code></td>
                    <td>{k.environment}</td>
                    <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "—"}</td>
                    <td>{k.revokedAt ? "Revoked" : "Active"}</td>
                    <td style={{ textAlign: "right" }}>
                      {!k.revokedAt && (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void revokeKey(k.id)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
