"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { trpc } from "@/lib/trpc-client";
import { ApiTokenScope } from "@prisma/client";
import { useDashboard } from "../dashboard-shell";
import { signIn } from "next-auth/react";
import { BackButton } from "@/components/ui/back-button";
import { pushToast, confirmAction } from "@/components/ui/toast";

// ── Plugin key helpers (client-only localStorage) ────────────────────────────
interface PluginKey {
  id: string;
  name: string;
  integrationType: string;
  keyPrefix: string;
  rawKey: string;
  createdAt: string;
  revokedAt?: string;
}

const PLUGIN_KEY_TYPES: Record<string, { label: string; short: string; color: string }> = {
  slack:   { label: "Slack",         short: "sl", color: "#4A154B" },
  github:  { label: "GitHub App",    short: "gh", color: "#24292E" },
  webhook: { label: "Custom Webhook",short: "wh", color: "#0ea5e9" },
  zapier:  { label: "Zapier",        short: "zp", color: "#FF4A00" },
};

function genId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function loadPluginKeys(workspaceId: string): PluginKey[] {
  try {
    const raw = localStorage.getItem(`syncbay_plugin_keys_${workspaceId}`);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function savePluginKeys(workspaceId: string, keys: PluginKey[]) {
  localStorage.setItem(`syncbay_plugin_keys_${workspaceId}`, JSON.stringify(keys));
}

// ── Scope metadata ────────────────────────────────────────────────────────────
const SCOPE_META: Record<ApiTokenScope, { label: string; desc: string; color: string }> = {
  READ_ONLY:    { label: "READ_ONLY",    desc: "Read metrics, logs, and workspace metadata",         color: "var(--text-muted)" },
  DEPLOY_ONLY:  { label: "DEPLOY_ONLY",  desc: "Trigger deployments and update environment variables", color: "#f59e0b" },
  FULL_ACCESS:  { label: "FULL_ACCESS",  desc: "Full administrative control across the workspace",    color: "#06b6d4" },
};

export default function SettingsPage() {
  const dashboard = useDashboard();
  const { data: fetchedWorkspaces } = trpc.workspace.list.useQuery();
  const workspaces = dashboard?.workspaces || fetchedWorkspaces;
  const [selectedWsId, setSelectedWsId] = useState<string>("");

  // ── GitHub ──────────────────────────────────────────────────────────────────
  const { data: ghStatus, isLoading: ghLoading, refetch: refetchGhStatus } = trpc.github.getConnectionStatus.useQuery();
  const connectPatMutation = trpc.github.connectPersonalAccessToken.useMutation();
  const disconnectGhMutation = trpc.github.disconnect.useMutation();
  const [patInput, setPatInput] = useState("");
  const [patError, setPatError] = useState("");
  const [patSuccess, setPatSuccess] = useState("");
  const [showPatInput, setShowPatInput] = useState(false);
  const [isConnectingPat, setIsConnectingPat] = useState(false);

  const activeWorkspace =
    workspaces?.find((w) => w.id === (selectedWsId || dashboard?.currentWorkspace?.id)) ||
    dashboard?.currentWorkspace ||
    workspaces?.[0];

  const workspaceId = activeWorkspace?.id;

  // ── API Tokens ──────────────────────────────────────────────────────────────
  const { data: tokens, isLoading: tokensLoading, refetch: refetchTokens } =
    trpc.token.list.useQuery({ workspaceId: workspaceId! }, { enabled: !!workspaceId });

  const createTokenMutation = trpc.token.create.useMutation();
  const revokeTokenMutation  = trpc.token.revoke.useMutation();

  // 3-step modal: 0=closed, 1=form, 2=reveal, 3=done
  const [tokenModalStep, setTokenModalStep] = useState<0 | 1 | 2 | 3>(0);
  const [newTokenName, setNewTokenName]   = useState("");
  const [newTokenScope, setNewTokenScope] = useState<ApiTokenScope>(ApiTokenScope.DEPLOY_ONLY);
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken]     = useState(false);
  const [tokenError, setTokenError]       = useState("");
  // Local set of recently-revoked ids (fade-out before backend refresh)
  const [localRevoked, setLocalRevoked]   = useState<Set<string>>(new Set());
  const [fadingOut, setFadingOut]         = useState<Set<string>>(new Set());

  // ── Billing ─────────────────────────────────────────────────────────────────
  const { data: billingSummary } = trpc.billing.getBillingSummary.useQuery(
    { workspaceId: workspaceId! }, { enabled: !!workspaceId }
  );
  const updateCapMutation = trpc.workspace.updateSpendingCap.useMutation();
  const [capDollars, setCapDollars] = useState<string>("");
  const [capSuccessMsg, setCapSuccessMsg] = useState("");
  const [capErrorMsg, setCapErrorMsg]     = useState("");

  useEffect(() => {
    if (activeWorkspace) {
      setCapDollars(
        activeWorkspace.spendingCapCents != null
          ? (activeWorkspace.spendingCapCents / 100).toString()
          : ""
      );
    }
  }, [activeWorkspace?.id, activeWorkspace?.spendingCapCents]);

  // ── Appearance ──────────────────────────────────────────────────────────────
  const [bgMotionMode, setBgMotionMode]     = useState<"auto" | "subtle" | "hero" | "paused">("auto");
  const [appearanceSaved, setAppearanceSaved] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("syncbay_cosmic_motion");
      if (saved && ["auto", "subtle", "hero", "paused"].includes(saved)) setBgMotionMode(saved as any);
      const handler = (e: any) => {
        if (e?.detail && ["auto", "subtle", "hero", "paused"].includes(e.detail)) setBgMotionMode(e.detail);
      };
      window.addEventListener("syncbay-cosmic-motion-change", handler as any);
      return () => window.removeEventListener("syncbay-cosmic-motion-change", handler as any);
    }
  }, []);

  const handleSelectBgMode = (mode: "auto" | "subtle" | "hero" | "paused") => {
    setBgMotionMode(mode);
    if (typeof window !== "undefined") {
      localStorage.setItem("syncbay_cosmic_motion", mode);
      window.dispatchEvent(new CustomEvent("syncbay-cosmic-motion-change", { detail: mode }));
      setAppearanceSaved(true);
      setTimeout(() => setAppearanceSaved(false), 2500);
    }
  };

  // ── Plugin keys (localStorage) ───────────────────────────────────────────────
  const [pluginKeys, setPluginKeys] = useState<PluginKey[]>([]);
  // ── Runner key rotation (super admin; staged, dual-accept) ───────────────
  const [rotation, setRotation] = useState<any>(null);
  const [rotationEnv, setRotationEnv] = useState<any>(null);
  const [rotationSecret, setRotationSecret] = useState<string | null>(null);
  const [rotationBusy, setRotationBusy] = useState(false);
  const [rotationError, setRotationError] = useState("");
  const [rotationForbidden, setRotationForbidden] = useState(false);
  const loadRotation = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/admin/runner-key", { cache: "no-store" });
      if (res.status === 403) { setRotationForbidden(true); return; }
      const data = await res.json();
      if (data.ok) { setRotation(data.rotation); setRotationEnv(data.env); }
    } catch { /* status stays unknown */ }
  }, []);
  useEffect(() => { loadRotation(); }, [loadRotation]);
  const rotationAction = useCallback(async (action: string) => {
    setRotationBusy(true); setRotationError("");
    try {
      const res = await fetch("/api/v1/admin/runner-key", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!data.ok) { setRotationError(data.error || "Rotation action failed"); return; }
      if (action === "stage" && data.secret) setRotationSecret(data.secret);
      setRotation(data.rotation);
      pushToast("success", action === "stage" ? "New runner key staged — copy it now, shown once" : `Runner key ${action} succeeded`);
      loadRotation();
    } catch (e: any) { setRotationError(e?.message || "Rotation action failed"); }
    finally { setRotationBusy(false); }
  }, [loadRotation]);

  const [showPluginModal, setShowPluginModal] = useState(false);
  const [pluginKeyType, setPluginKeyType]   = useState<string>("slack");
  const [pluginKeyName, setPluginKeyName]   = useState<string>("");
  const [newPluginKey, setNewPluginKey]     = useState<PluginKey | null>(null);
  const [copiedPlugin, setCopiedPlugin]     = useState(false);

  useEffect(() => {
    if (workspaceId) setPluginKeys(loadPluginKeys(workspaceId));
  }, [workspaceId]);

  const generatePluginKey = useCallback(() => {
    if (!workspaceId || !pluginKeyName.trim()) return;
    const short = PLUGIN_KEY_TYPES[pluginKeyType]?.short ?? "xx";
    const hex   = Array.from(crypto.getRandomValues(new Uint8Array(24)))
                       .map((b) => b.toString(16).padStart(2, "0")).join("");
    const raw   = `sbp_${short}_${hex}`;
    const entry: PluginKey = {
      id:              genId(),
      name:            pluginKeyName.trim(),
      integrationType: pluginKeyType,
      keyPrefix:       `sbp_${short}_••••${hex.slice(-4)}`,
      rawKey:          raw,
      createdAt:       new Date().toISOString(),
    };
    const updated = [...pluginKeys, entry];
    savePluginKeys(workspaceId, updated);
    setPluginKeys(updated);
    setNewPluginKey(entry);
  }, [workspaceId, pluginKeyName, pluginKeyType, pluginKeys]);

  const revokePluginKey = useCallback((id: string) => {
    if (!workspaceId) return;
    const updated = pluginKeys.map((k) =>
      k.id === id ? { ...k, revokedAt: new Date().toISOString() } : k
    );
    savePluginKeys(workspaceId, updated);
    setPluginKeys(updated);
  }, [workspaceId, pluginKeys]);

  // ── Handlers ─────────────────────────────────────────────────────────────────
  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !newTokenName.trim()) return;
    setTokenError("");
    try {
      const res = await createTokenMutation.mutateAsync({
        workspaceId,
        name: newTokenName.trim(),
        scope: newTokenScope,
      });
      setCreatedRawToken(res.rawToken);
      setTokenModalStep(2);
      await refetchTokens();
    } catch (err: any) {
      setTokenError(err.message || "Failed to create API token");
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    if (!(await confirmAction("Revoke this token? Any integrations using it will immediately lose access."))) return;
    try {
      await revokeTokenMutation.mutateAsync({ tokenId });
      // Local "revoked" state → show badge, fade after 30 s, then refresh
      setLocalRevoked((s) => new Set(s).add(tokenId));
      setTimeout(() => {
        setFadingOut((s) => new Set(s).add(tokenId));
        setTimeout(() => {
          setLocalRevoked((s) => { const n = new Set(s); n.delete(tokenId); return n; });
          setFadingOut((s) => { const n = new Set(s); n.delete(tokenId); return n; });
          refetchTokens();
        }, 1000);
      }, 29_000);
    } catch (err: any) {
      pushToast("error", `Failed to revoke token: ${err.message}`);
    }
  };

  const openCreateModal = () => {
    setTokenModalStep(1);
    setNewTokenName("");
    setNewTokenScope(ApiTokenScope.DEPLOY_ONLY);
    setCreatedRawToken(null);
    setTokenError("");
    setCopiedToken(false);
  };

  const handleUpdateSpendingCap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setCapErrorMsg(""); setCapSuccessMsg("");
    try {
      const cents = capDollars.trim() === "" ? null : Math.round(parseFloat(capDollars) * 100);
      if (cents !== null && (isNaN(cents) || cents < 0)) {
        setCapErrorMsg("Please enter a valid positive dollar amount or leave empty for unlimited.");
        return;
      }
      await updateCapMutation.mutateAsync({ workspaceId, spendingCapCents: cents });
      setCapSuccessMsg("Spending cap updated successfully.");
      setTimeout(() => setCapSuccessMsg(""), 4000);
    } catch (err: any) {
      setCapErrorMsg(err.message || "Failed to update spending cap.");
    }
  };

  const copyText = (text: string, cb: (v: boolean) => void) => {
    navigator.clipboard.writeText(text);
    cb(true);
    setTimeout(() => cb(false), 2500);
  };

  // ── Render ────────────────────────────────────────────────────────────────────
  return (
    <div className="fade-in" style={{ maxWidth: "960px", margin: "0 auto" }}>
      <div style={{ marginBottom: "16px" }}>
        <BackButton fallbackUrl="/dashboard" label="Back to Dashboard" />
      </div>

      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Configure access tokens, keys, GitHub connection, appearance, and billing.
          </p>
        </div>
        {workspaces && workspaces.length > 1 && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Workspace:</span>
            <select
              className="input"
              style={{ width: "auto", padding: "6px 12px", fontSize: "0.875rem" }}
              value={selectedWsId || activeWorkspace?.id}
              onChange={(e) => { setSelectedWsId(e.target.value); dashboard?.setCurrentWorkspaceId(e.target.value); }}
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>{ws.name} ({ws.slug})</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* ── User Profile ──────────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <h3 style={{ marginBottom: "6px" }}>User Profile</h3>
        <p style={{ fontSize: "0.875rem", marginBottom: "20px" }}>
          Your personal account details and authentication configuration.
        </p>
        {(() => {
          const cm = activeWorkspace?.members?.find((m: any) => m.userId === dashboard?.user?.id);
          const name  = dashboard?.user?.name  || cm?.user?.name  || "Developer";
          const email = dashboard?.user?.email || cm?.user?.email || "developer@syncbay.local";
          const role  = cm?.role || (activeWorkspace?.isPersonal ? "OWNER" : "MEMBER");
          return (
            <>
              <div className="grid-2" style={{ gap: "20px" }}>
                <div className="field"><label>Name</label><input type="text" className="input" value={name} disabled /></div>
                <div className="field"><label>Email Address</label><input type="email" className="input" value={email} disabled /></div>
              </div>
              <div style={{ marginTop: "20px", padding: "12px 16px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: "0.875rem" }}>Role in {activeWorkspace?.name}</div>
                  <div style={{ fontSize: "0.8125rem", color: "var(--text-muted)", marginTop: "2px" }}>
                    {role === "OWNER" ? "Full administrative permissions across services, secrets, billing, and team members."
                      : role === "ADMIN"  ? "Administrative permissions to manage services, deployments, and team collaborators."
                      : role === "MEMBER" ? "Operational permissions to build, deploy, and configure services and databases."
                      : "Read-only access to view logs, metrics, and deployment statuses."}
                  </div>
                </div>
                <span className={`badge ${role === "OWNER" ? "badge-sleeping" : role === "ADMIN" ? "badge-building" : role === "MEMBER" ? "badge-active" : "badge-queued"}`}>{role}</span>
              </div>
            </>
          );
        })()}
      </div>

      {/* ── Appearance ───────────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
          <h3 style={{ margin: 0 }}>Appearance &amp; 3D Atmosphere</h3>
          {appearanceSaved && <span className="badge badge-active" style={{ fontSize: "0.75rem" }}>Saved ✓</span>}
        </div>
        <p style={{ fontSize: "0.875rem", marginBottom: "20px" }}>
          Customize the WebGL 3D deep space background and server rack cluster visual effects.
        </p>
        <div className="grid-2" style={{ gap: "16px" }}>
          {[
            { id: "auto",   title: "Auto / Adaptive",      desc: "Dynamic 3D Cyber Core on landing, subtle periphery in console.", badge: "Default",        icon: "✨" },
            { id: "subtle", title: "Subtle (Recommended)", desc: "Gentle warp starfield, low opacity dimmed server rack.",          badge: "Minimal Clutter", icon: "🌌" },
            { id: "hero",   title: "Hero 3D Core",         desc: "Full high-fidelity metallic server cluster with parallax.",       badge: "Full 3D",         icon: "🚀" },
            { id: "paused", title: "Off (High Contrast)",  desc: "Disables WebGL canvas for maximum battery life.",                badge: "Performance",     icon: "⚡" },
          ].map((item) => {
            const sel = bgMotionMode === item.id;
            return (
              <div key={item.id} onClick={() => handleSelectBgMode(item.id as any)} style={{ padding: "16px", borderRadius: "var(--radius-md)", border: sel ? "2px solid var(--brand-primary)" : "1px solid var(--border-subtle)", background: sel ? "rgba(6,182,212,0.08)" : "var(--bg-overlay)", cursor: "pointer", transition: "all 0.2s ease" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontSize: "1.25rem" }}>{item.icon}</span>
                    <strong style={{ fontSize: "0.9375rem", color: sel ? "var(--brand-primary)" : "var(--text-primary)" }}>{item.title}</strong>
                  </div>
                  <span className={`badge ${sel ? "badge-active" : "badge-queued"}`} style={{ fontSize: "0.7rem" }}>{sel ? "Active ✓" : item.badge}</span>
                </div>
                <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", margin: 0 }}>{item.desc}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── GitHub Integration ───────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "16px" }}>
          <div>
            <h3 style={{ marginBottom: "6px" }}>GitHub Integration</h3>
            <p style={{ fontSize: "0.875rem" }}>Connect your GitHub account to import repositories and auto-trigger deployments.</p>
          </div>
          {ghLoading ? (
            <span className="badge badge-queued">Checking...</span>
          ) : ghStatus?.isConnected ? (
            <span className="badge badge-active" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: "#10b981", display: "inline-block" }} />
              Connected as @{ghStatus.username}
            </span>
          ) : (
            <span className="badge badge-failed">Not Connected</span>
          )}
        </div>

        {patSuccess && <div style={{ padding: "10px 14px", background: "rgba(16,185,129,0.15)", border: "1px solid rgba(16,185,129,0.35)", color: "#6ee7b7", borderRadius: "var(--radius-sm)", fontSize: "0.875rem", marginBottom: "16px" }}>{patSuccess}</div>}
        {patError   && <div style={{ padding: "10px 14px", background: "rgba(239,68,68,0.15)",  border: "1px solid rgba(239,68,68,0.35)",  color: "#fca5a5", borderRadius: "var(--radius-sm)", fontSize: "0.875rem", marginBottom: "16px" }}>{patError}</div>}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", flexWrap: "wrap", gap: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {ghStatus?.avatarUrl
              ? <img src={ghStatus.avatarUrl} alt={ghStatus.username || "GH"} style={{ width: "36px", height: "36px", borderRadius: "50%", border: "1px solid var(--border-subtle)" }} />
              : <div style={{ fontSize: "28px" }}>🐙</div>}
            <div>
              <div style={{ fontWeight: 600, fontSize: "0.9375rem" }}>
                {ghStatus?.isConnected ? `GitHub Account: @${ghStatus.username}` : "GitHub Not Connected"}
              </div>
              <div style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                {ghStatus?.isConnected
                  ? `Repository access authorized (${ghStatus.hasRepoScope ? "Full Repo Scope" : "User Scope"}). Push webhooks active.`
                  : "Connect your GitHub account or paste a Personal Access Token (PAT)."}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={() => signIn("github", { callbackUrl: typeof window !== "undefined" ? window.location.href : "/dashboard/settings" })} className="btn btn-secondary btn-sm">
              {ghStatus?.isConnected ? "Reconnect OAuth" : "Connect with OAuth"}
            </button>
            <button type="button" onClick={() => { setShowPatInput(!showPatInput); setPatError(""); setPatSuccess(""); }} className="btn btn-ghost btn-sm">
              {showPatInput ? "Cancel" : "Use Access Token (PAT)"}
            </button>
            {ghStatus?.isConnected && (
              <button type="button" onClick={async () => { if (await confirmAction("Disconnect GitHub account?")) { await disconnectGhMutation.mutateAsync(); await refetchGhStatus(); } }} disabled={disconnectGhMutation.isPending} className="btn btn-ghost btn-sm" style={{ color: "var(--status-crashed)" }}>
                Disconnect
              </button>
            )}
          </div>
        </div>

        {showPatInput && (
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (!patInput.trim()) return;
            setPatError(""); setPatSuccess(""); setIsConnectingPat(true);
            try {
              const res = await connectPatMutation.mutateAsync({ token: patInput.trim() });
              setPatSuccess(`Successfully connected to GitHub as @${res.username}!`);
              setPatInput(""); setShowPatInput(false);
              await refetchGhStatus();
            } catch (err: any) {
              setPatError(err.message || "Failed to validate GitHub token.");
            } finally { setIsConnectingPat(false); }
          }} style={{ marginTop: "16px", padding: "16px", background: "var(--bg-surface)", border: "1px solid var(--border-emphasis)", borderRadius: "var(--radius-md)" }}>
            <label style={{ display: "block", fontSize: "0.875rem", fontWeight: 600, marginBottom: "6px" }}>GitHub Personal Access Token</label>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "12px" }}>
              Create a token at <a href="https://github.com/settings/tokens" target="_blank" rel="noreferrer" style={{ color: "var(--brand-primary)", textDecoration: "underline" }}>GitHub Settings → Personal access tokens</a> with <code>repo</code> and <code>read:user</code> permissions.
            </p>
            <div style={{ display: "flex", gap: "10px" }}>
              <input type="password" className="input" placeholder="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" value={patInput} onChange={(e) => setPatInput(e.target.value)} style={{ flex: 1, fontFamily: "monospace", fontSize: "0.875rem" }} />
              <button type="submit" disabled={isConnectingPat || !patInput.trim()} className="btn btn-primary btn-sm" style={{ minWidth: "120px", justifyContent: "center" }}>
                {isConnectingPat ? "Verifying..." : "Save Token"}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* ── API Access Tokens ────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "16px" }}>
          <div>
            <h3 style={{ marginBottom: "6px" }}>API Access Tokens</h3>
            <p style={{ fontSize: "0.875rem" }}>
              Tokens allow CLI, GitHub Actions, and external agents to authenticate with Syncbay.
            </p>
          </div>
          <button onClick={openCreateModal} className="btn btn-primary btn-sm">＋ Create Token</button>
        </div>

        {tokensLoading ? (
          <div style={{ textAlign: "center", padding: "32px" }}>
            <div className="loading-bar" style={{ width: "160px", margin: "0 auto 12px" }} />
            <p style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>Loading tokens...</p>
          </div>
        ) : !tokens?.length ? (
          <div className="empty-state" style={{ padding: "32px 16px" }}>
            <div style={{ fontSize: "24px", marginBottom: "8px" }}>🔑</div>
            <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>No API access tokens for this workspace yet.</p>
          </div>
        ) : (
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Scope</th>
                  <th>Last Used</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((tok) => {
                  const isRevoked = !!tok.revokedAt || localRevoked.has(tok.id);
                  const isFading  = fadingOut.has(tok.id);
                  const scopeMeta = SCOPE_META[tok.scope as ApiTokenScope] ?? SCOPE_META.READ_ONLY;
                  return (
                    <tr key={tok.id} style={{ opacity: isFading ? 0 : 1, transition: "opacity 1s", textDecoration: isRevoked ? "line-through" : "none" }}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: "0.875rem" }}>{tok.name}</div>
                        <div style={{ display: "flex", alignItems: "center", gap: "4px", marginTop: "2px" }}>
                          <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>🔒</span>
                          <code style={{ fontSize: "0.75rem", color: "var(--brand-accent)", fontFamily: "var(--font-mono, monospace)" }}>
                            {tok.tokenPrefix}
                          </code>
                        </div>
                        {tok.user?.email && (
                          <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "1px" }}>
                            {tok.user.name || tok.user.email}
                          </div>
                        )}
                      </td>
                      <td>
                        <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: "4px", fontSize: "0.6875rem", fontWeight: 600, background: `${scopeMeta.color}22`, color: scopeMeta.color, border: `1px solid ${scopeMeta.color}44` }}>
                          {tok.scope}
                        </span>
                      </td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                        {tok.lastUsedAt ? new Date(tok.lastUsedAt).toLocaleDateString() : <span style={{ color: "var(--text-muted)" }}>Never</span>}
                      </td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                        {new Date(tok.createdAt).toLocaleDateString()}
                      </td>
                      <td>
                        {isRevoked
                          ? <span className="badge badge-failed" style={{ fontSize: "0.6875rem" }}>Revoked</span>
                          : <span className="badge badge-active" style={{ fontSize: "0.6875rem" }}>Active</span>}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {!isRevoked && (
                          <button onClick={() => handleRevokeToken(tok.id)} className="btn btn-danger btn-sm" disabled={revokeTokenMutation.isPending}>
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Access Keys ──────────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
          <div>
            <h3 style={{ marginBottom: "6px" }}>Access Keys</h3>
            <p style={{ fontSize: "0.875rem" }}>
              Workspace-level symmetric secrets used for runner webhook signing and programmatic runner access.
            </p>
          </div>
          <span className="badge badge-queued" style={{ fontSize: "0.75rem" }}>Infrastructure</span>
        </div>

        <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
          {/* Runner Webhook Secret */}
          <div style={{ padding: "14px 16px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <span style={{ fontSize: "1.25rem" }}>🔐</span>
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.875rem" }}>Runner Webhook Secret</div>
                <div style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                  Used to sign every runner API call with HMAC-SHA256.
                  Set via <code style={{ fontFamily: "monospace", background: "var(--bg-base)", padding: "0 4px", borderRadius: "3px" }}>RUNNER_WEBHOOK_SECRET</code> env var.
                </div>
              </div>
            </div>
            <span className="badge badge-active" style={{ fontSize: "0.75rem" }}>Configured via env</span>
          </div>

          {/* Access Key display */}
          <div style={{ padding: "14px 16px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.875rem" }}>Rotate Access Key</div>
                <div style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                  Generates a new <code style={{ fontFamily: "monospace", background: "var(--bg-base)", padding: "0 4px", borderRadius: "3px" }}>sbr_ak_…</code> secret. The new value must be re-deployed to both the control plane and the runner host.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={rotationBusy || rotationForbidden}
                title={rotationForbidden ? "Super admin only" : "Stage a new runner key (dual-accept, no downtime)"}
                onClick={async () => {
                  if (await confirmAction("Stage a new runner key? The new secret is shown once. Deploy it as RUNNER_SECRET_NEXT on the runner host and control plane, verify, then swap env and activate.")) {
                    rotationAction("stage");
                  }
                }}
              >
                🔄 Rotate Key
              </button>
            </div>
            <div style={{ marginTop: "12px", padding: "10px 12px", background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.3)", borderRadius: "var(--radius-sm)", fontSize: "0.8125rem", color: "#fbbf24" }}>
              Staged rotation, dual-accept — no 401 window: 1) Stage here (super admin, secret shown once). 2) Set <code>RUNNER_SECRET_NEXT</code> on the runner host + control plane, redeploy/restart. 3) Verify. 4) Swap: <code>RUNNER_SECRET</code>=new, <code>RUNNER_SECRET_PREVIOUS</code>=old, remove NEXT, redeploy. 5) Activate, then remove PREVIOUS to retire the old key.
            </div>
            {rotationForbidden && <div style={{ marginTop: "10px", fontSize: "0.8125rem", color: "var(--text-muted)" }}>Runner key rotation is super-admin only.</div>}
            {rotation && (
              <div style={{ marginTop: "10px", fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                Latest rotation: <strong>{rotation.status}</strong> · fingerprint <code>{rotation.fingerprint}</code>
                {rotationEnv ? <> · NEXT {rotationEnv.nextConfigured ? "configured" : "not set"} · PREVIOUS {rotationEnv.previousConfigured ? "configured" : "not set"}</> : null}
              </div>
            )}
            {rotationSecret && (
              <div style={{ marginTop: "10px", padding: "10px 12px", background: "rgba(15,15,31,0.14)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-sm)", fontSize: "0.8125rem" }}>
                <div style={{ marginBottom: "6px" }}>New secret — shown once, copy it into <code>RUNNER_SECRET_NEXT</code> on both sides:</div>
                <code style={{ wordBreak: "break-all" }}>{rotationSecret}</code>
                <div style={{ marginTop: "8px", display: "flex", gap: "8px" }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigator.clipboard?.writeText(rotationSecret)}>Copy</button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRotationSecret(null)}>Hide</button>
                </div>
              </div>
            )}
            {rotationError && <div style={{ marginTop: "10px", fontSize: "0.8125rem", color: "#f87171" }}>{rotationError}</div>}
            {rotation && ["STAGED", "VERIFIED"].includes(rotation.status) && !rotationForbidden && (
              <div style={{ marginTop: "10px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-secondary btn-sm" disabled={rotationBusy} onClick={() => rotationAction("verify")}>Verify runner accepts next key</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={rotationBusy || rotation.status !== "VERIFIED"} onClick={() => rotationAction("activate")}>Activate (after env swap)</button>
                <button type="button" className="btn btn-danger btn-sm" disabled={rotationBusy} onClick={() => rotationAction("cancel")}>Cancel rotation</button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Plugin API Keys ───────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
          <div>
            <h3 style={{ marginBottom: "6px" }}>Plugin API Keys</h3>
            <p style={{ fontSize: "0.875rem" }}>
              Third-party integration keys for Slack, GitHub Apps, Zapier, and custom webhooks.
            </p>
          </div>
          <button onClick={() => { setShowPluginModal(true); setPluginKeyName(""); setNewPluginKey(null); setCopiedPlugin(false); }} className="btn btn-secondary btn-sm">
            ＋ Generate Plugin Key
          </button>
        </div>

        {pluginKeys.length === 0 ? (
          <div className="empty-state" style={{ padding: "28px 16px" }}>
            <div style={{ fontSize: "24px", marginBottom: "8px" }}>🔌</div>
            <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>No integrations configured yet.</p>
          </div>
        ) : (
          <div className="table-wrapper" style={{ marginTop: "16px" }}>
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Key</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pluginKeys.map((pk) => {
                  const meta = PLUGIN_KEY_TYPES[pk.integrationType];
                  return (
                    <tr key={pk.id} style={{ opacity: pk.revokedAt ? 0.5 : 1, textDecoration: pk.revokedAt ? "line-through" : "none" }}>
                      <td style={{ fontWeight: 600, fontSize: "0.875rem" }}>{pk.name}</td>
                      <td>
                        <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: "4px", fontSize: "0.6875rem", fontWeight: 600, background: `${meta?.color ?? "#666"}22`, color: meta?.color ?? "var(--text-muted)", border: `1px solid ${meta?.color ?? "#666"}44` }}>
                          {meta?.label ?? pk.integrationType}
                        </span>
                      </td>
                      <td>
                        <code style={{ fontSize: "0.8125rem", color: "var(--brand-accent)", fontFamily: "var(--font-mono, monospace)" }}>{pk.keyPrefix}</code>
                      </td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                        {new Date(pk.createdAt).toLocaleDateString()}
                      </td>
                      <td>
                        {pk.revokedAt
                          ? <span className="badge badge-failed" style={{ fontSize: "0.6875rem" }}>Revoked</span>
                          : <span className="badge badge-active" style={{ fontSize: "0.6875rem" }}>Active</span>}
                      </td>
                      <td style={{ textAlign: "right", display: "flex", gap: "6px", justifyContent: "flex-end" }}>
                        {!pk.revokedAt && (
                          <>
                            <button onClick={() => copyText(pk.rawKey, () => {})} className="btn btn-ghost btn-sm" title="Copy full key">📋</button>
                            <button onClick={async () => { if (await confirmAction(`Revoke plugin key "${pk.name}"?`)) revokePluginKey(pk.id); }} className="btn btn-danger btn-sm">Revoke</button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Billing & Spending Cap ────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <h3 style={{ marginBottom: "6px" }}>Workspace Spending Cap</h3>
        <p style={{ fontSize: "0.875rem", marginBottom: "20px" }}>
          Set a monthly financial budget cap in USD. At 80 % an alert fires; at 100 % services scale to zero.
        </p>

        {capSuccessMsg && <div style={{ padding: "10px 14px", borderRadius: "var(--radius-md)", background: "rgba(34,197,94,0.15)", border: "1px solid rgba(34,197,94,0.3)", color: "#4ade80", fontSize: "0.8125rem", marginBottom: "16px" }}>{capSuccessMsg}</div>}
        {capErrorMsg   && <div style={{ padding: "10px 14px", borderRadius: "var(--radius-md)", background: "rgba(239,68,68,0.15)",  border: "1px solid rgba(239,68,68,0.3)",  color: "#f87171", fontSize: "0.8125rem", marginBottom: "16px" }}>{capErrorMsg}</div>}

        <form onSubmit={handleUpdateSpendingCap} style={{ maxWidth: "480px" }}>
          <div className="field" style={{ marginBottom: "16px" }}>
            <label>Monthly Spending Cap ($ USD)</label>
            <div style={{ position: "relative" }}>
              <span style={{ position: "absolute", left: "12px", top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)", fontWeight: 600 }}>$</span>
              <input type="number" step="1" min="0" className="input" style={{ paddingLeft: "28px" }} placeholder="e.g. 50 (leave blank for unlimited)" value={capDollars} onChange={(e) => setCapDollars(e.target.value)} />
            </div>
            <span className="field-hint">Leave blank or 0 for unlimited compute spend.</span>
          </div>
          <button type="submit" className="btn btn-primary" disabled={updateCapMutation.isPending}>
            {updateCapMutation.isPending ? "Saving..." : "Save Spending Cap"}
          </button>
        </form>

        <div style={{ marginTop: "24px", paddingTop: "20px", borderTop: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "16px" }}>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 600 }}>Payment Method &amp; Prepaid Balance</div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "4px" }}>
              <span style={{ fontSize: "1.25rem" }}>💳</span>
              <div>
                <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>
                  Saved cards live in Manage billing (Polar portal)
                </span>
                <span style={{ color: "var(--text-muted)", fontSize: "0.8125rem", marginLeft: "8px" }}>
                  · Cloud Balance: ${((billingSummary?.creditBalanceCents ?? 0) / 100).toFixed(2)}
                </span>
              </div>
            </div>
          </div>
          <Link href="/dashboard/usage" className="btn btn-secondary btn-sm">Manage Billing, Invoices &amp; Top-Up →</Link>
        </div>
      </div>

      {/* ── Who Builds Syncbay ───────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "20px" }}>🇵🇰</span>
            <h3 style={{ margin: 0 }}>Who Builds Syncbay</h3>
          </div>
          <span className="badge badge-active" style={{ fontSize: "0.7rem" }}>MSNS-DEV</span>
        </div>
        <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "16px" }}>
          Syncbay is built in Pakistan by <strong>MSNS-DEV</strong>. The control plane runs on Vercel with platform data on AWS RDS; your apps run on Syncbay runner hosts behind the Syncbay edge proxy.
        </p>
        <div className="grid-2" style={{ gap: "12px", marginBottom: "16px" }}>
          <div style={{ padding: "12px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "4px" }}>Maker</div>
            <div style={{ fontWeight: 700, fontSize: "0.875rem" }}>MSNS-DEV</div>
            <div style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>Pakistan · github.com/MSNS-DEV</div>
          </div>
          <div style={{ padding: "12px", background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "4px" }}>Where Your Apps Run</div>
            <div style={{ fontWeight: 700, fontSize: "0.875rem" }}>Syncbay runner hosts</div>
            <div style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>Behind Vercel edge · support@syncbay.app</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
          <Link href="/pricing" className="btn btn-secondary btn-sm">💎 View Plans &amp; Pricing</Link>
          <a href="mailto:compliance@syncbay.app" className="btn btn-ghost btn-sm" style={{ color: "var(--text-muted)" }}>Request Compliance Packet ↗</a>
        </div>
      </div>

      {/* ── Create Token Modal (3-step) ─────────────────────────────────────── */}
      {tokenModalStep > 0 && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(4px)", display: "grid", placeItems: "center", zIndex: 9999, padding: "20px" }}
             onClick={() => { if (tokenModalStep === 1) setTokenModalStep(0); }}>
          <div className="card" style={{ width: "100%", maxWidth: "520px" }} onClick={(e) => e.stopPropagation()}>

            {/* Step header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
              <div>
                <h3 style={{ margin: 0 }}>Create API Access Token</h3>
                <div style={{ display: "flex", gap: "6px", marginTop: "8px" }}>
                  {[1, 2, 3].map((s) => (
                    <div key={s} style={{ height: "3px", width: "40px", borderRadius: "2px", background: tokenModalStep >= s ? "var(--brand-primary)" : "var(--border-default)", transition: "background 0.3s" }} />
                  ))}
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginLeft: "4px" }}>Step {tokenModalStep} of 3</span>
                </div>
              </div>
              {tokenModalStep === 1 && (
                <button onClick={() => setTokenModalStep(0)} className="btn btn-ghost btn-sm" style={{ fontSize: "1.1rem", padding: "2px 8px" }}>✕</button>
              )}
            </div>

            {/* Step 1: Form */}
            {tokenModalStep === 1 && (
              <form onSubmit={handleCreateToken} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                  Generate an API token for <strong>{activeWorkspace?.name}</strong>.
                </p>

                {tokenError && (
                  <div style={{ padding: "10px 14px", borderRadius: "var(--radius-md)", background: "rgba(239,68,68,0.15)", color: "#f87171", fontSize: "0.8125rem", border: "1px solid rgba(239,68,68,0.3)" }}>
                    {tokenError}
                  </div>
                )}

                <div className="field">
                  <label>Token Description</label>
                  <input type="text" className="input" placeholder="e.g. GitHub Actions CI/CD" value={newTokenName} onChange={(e) => setNewTokenName(e.target.value)} required />
                </div>

                <div className="field">
                  <label>Access Scope</label>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "4px" }}>
                    {(Object.entries(SCOPE_META) as [ApiTokenScope, typeof SCOPE_META[ApiTokenScope]][]).map(([scope, meta]) => (
                      <div key={scope} onClick={() => setNewTokenScope(scope)} style={{ padding: "10px 14px", borderRadius: "var(--radius-md)", border: newTokenScope === scope ? `2px solid ${meta.color}` : "1px solid var(--border-subtle)", background: newTokenScope === scope ? `${meta.color}11` : "var(--bg-overlay)", cursor: "pointer", transition: "all 0.15s" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <code style={{ fontSize: "0.8125rem", fontWeight: 700, color: meta.color }}>{meta.label}</code>
                          {newTokenScope === scope && <span style={{ fontSize: "0.75rem", color: meta.color }}>✓ Selected</span>}
                        </div>
                        <p style={{ margin: "4px 0 0", fontSize: "0.8125rem", color: "var(--text-secondary)" }}>{meta.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "12px", marginTop: "4px" }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setTokenModalStep(0)} disabled={createTokenMutation.isPending}>Cancel</button>
                  <button type="submit" className="btn btn-primary" disabled={createTokenMutation.isPending || !newTokenName.trim()}>
                    {createTokenMutation.isPending ? "Generating..." : "Generate Token →"}
                  </button>
                </div>
              </form>
            )}

            {/* Step 2: Reveal */}
            {tokenModalStep === 2 && createdRawToken && (
              <div>
                <div style={{ padding: "12px 14px", background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.3)", borderRadius: "var(--radius-sm)", color: "#fbbf24", fontSize: "0.875rem", marginBottom: "16px" }}>
                  ⚠️ This token will only be shown <strong>once</strong>. Copy it now and store it securely.
                </div>
                <div style={{ padding: "14px", background: "var(--bg-base)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-emphasis)", display: "flex", alignItems: "center", gap: "10px", marginBottom: "20px", wordBreak: "break-all" }}>
                  <code style={{ fontSize: "0.875rem", color: "var(--brand-accent)", flex: 1, fontFamily: "var(--font-mono, monospace)" }}>{createdRawToken}</code>
                  <button onClick={() => copyText(createdRawToken, setCopiedToken)} className="btn btn-secondary btn-sm" style={{ flexShrink: 0 }}>
                    {copiedToken ? "Copied! ✓" : "Copy"}
                  </button>
                </div>
                <div style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "16px" }}>
                  <p style={{ margin: 0 }}>Token <strong>{newTokenName || "New Token"}</strong> · Scope: <code style={{ color: SCOPE_META[newTokenScope]?.color }}>{newTokenScope}</code></p>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="btn btn-primary" onClick={() => setTokenModalStep(3)}>I&apos;ve copied it →</button>
                </div>
              </div>
            )}

            {/* Step 3: Done */}
            {tokenModalStep === 3 && (
              <div style={{ textAlign: "center", padding: "16px 0" }}>
                <div style={{ fontSize: "3rem", marginBottom: "12px" }}>✅</div>
                <h4 style={{ marginBottom: "8px" }}>Token Created Successfully</h4>
                <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginBottom: "20px" }}>
                  Your API token is active. Use it in the <code>Authorization: Bearer</code> header on API calls.
                </p>
                <div style={{ background: "rgba(15,15,31,0.14)", borderRadius: "var(--radius-md)", padding: "12px", marginBottom: "20px", fontSize: "0.8125rem", fontFamily: "monospace", textAlign: "left", color: "var(--text-secondary)" }}>
                  curl -H &quot;Authorization: Bearer {createdRawToken?.slice(0, 24)}…&quot; \<br />
                  &nbsp;&nbsp;https://www.syncbay.app/api/v1/projects
                </div>
                <button className="btn btn-primary" onClick={() => { setTokenModalStep(0); setCreatedRawToken(null); }}>Done</button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Plugin Key Modal ─────────────────────────────────────────────────── */}
      {showPluginModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(4px)", display: "grid", placeItems: "center", zIndex: 9999, padding: "20px" }}
             onClick={() => { if (!newPluginKey) setShowPluginModal(false); }}>
          <div className="card" style={{ width: "100%", maxWidth: "480px" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <h3 style={{ margin: 0 }}>Generate Plugin Key</h3>
              <button onClick={() => { setShowPluginModal(false); setNewPluginKey(null); }} className="btn btn-ghost btn-sm" style={{ fontSize: "1.1rem", padding: "2px 8px" }}>✕</button>
            </div>

            {newPluginKey ? (
              <div>
                <div style={{ padding: "12px 14px", background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.3)", borderRadius: "var(--radius-sm)", color: "#fbbf24", fontSize: "0.875rem", marginBottom: "16px" }}>
                  ⚠️ Copy this key now — it won&apos;t be shown again.
                </div>
                <div style={{ padding: "14px", background: "var(--bg-base)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-emphasis)", display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px", wordBreak: "break-all" }}>
                  <code style={{ fontSize: "0.8125rem", color: "var(--brand-accent)", flex: 1, fontFamily: "var(--font-mono, monospace)" }}>{newPluginKey.rawKey}</code>
                  <button onClick={() => copyText(newPluginKey.rawKey, setCopiedPlugin)} className="btn btn-secondary btn-sm" style={{ flexShrink: 0 }}>
                    {copiedPlugin ? "Copied! ✓" : "Copy"}
                  </button>
                </div>
                <button className="btn btn-primary" style={{ width: "100%", justifyContent: "center" }} onClick={() => { setShowPluginModal(false); setNewPluginKey(null); }}>Done</button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                <div className="field">
                  <label>Integration Type</label>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "4px" }}>
                    {Object.entries(PLUGIN_KEY_TYPES).map(([key, meta]) => (
                      <div key={key} onClick={() => setPluginKeyType(key)} style={{ padding: "10px", borderRadius: "var(--radius-md)", border: pluginKeyType === key ? `2px solid ${meta.color}` : "1px solid var(--border-subtle)", background: pluginKeyType === key ? `${meta.color}22` : "var(--bg-overlay)", cursor: "pointer", display: "flex", alignItems: "center", gap: "8px", transition: "all 0.15s" }}>
                        <span style={{ width: "10px", height: "10px", borderRadius: "50%", background: meta.color, flexShrink: 0 }} />
                        <span style={{ fontSize: "0.8125rem", fontWeight: 600 }}>{meta.label}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label>Key Name</label>
                  <input type="text" className="input" placeholder="e.g. Production Slack Bot" value={pluginKeyName} onChange={(e) => setPluginKeyName(e.target.value)} required />
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowPluginModal(false)}>Cancel</button>
                  <button type="button" className="btn btn-primary" disabled={!pluginKeyName.trim()} onClick={generatePluginKey}>Generate Key</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
