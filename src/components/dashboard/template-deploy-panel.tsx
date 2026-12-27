"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc-client";

const SERVICE_LABEL: Record<string, string> = { postgres: "PostgreSQL 16", redis: "Redis 7", valkey: "Valkey 8" };
const SERVICE_ICON: Record<string, string> = { postgres: "🐘", redis: "⚡", valkey: "⚡" };
const SERVICE_COLOR: Record<string, string> = {
  postgres: "rgba(59,130,246,0.15)",
  redis: "rgba(239,68,68,0.15)",
  valkey: "rgba(234,179,8,0.15)",
};

export interface TemplateDeployRequest {
  source: string;
  projectName: string;
  env: Record<string, string>;
}

/**
 * The template half of the new-project wizard: shows what the repository's syncbay.json will
 * provision (services, variables, port, health path) and collects variable values. Generated
 * secrets are created on the server; secret inputs are masked.
 */
export function TemplateDeployPanel({
  template,
  disabled,
  busy,
  onDeploy,
  onCancel,
}: {
  template: string;
  disabled?: boolean;
  busy?: boolean;
  onDeploy: (request: TemplateDeployRequest) => void;
  onCancel: () => void;
}) {
  const preview = trpc.template.preview.useQuery({ source: template }, { retry: false, staleTime: 60_000 });
  const data = preview.data;
  const manifest = data?.manifest ?? null;

  const [values, setValues] = useState<Record<string, string>>({});
  const [projectName, setProjectName] = useState("");
  const [touched, setTouched] = useState(false);

  const defaultName = data?.catalog?.slug || data?.source.repo.replace(/^syncbay-template-/, "") || "";
  const valueOf = (key: string, fallback: string | null) => values[key] ?? fallback ?? "";
  const missing = (manifest?.env || []).filter((e) => e.required && !e.generated && !valueOf(e.key, e.default).trim()).map((e) => e.key);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!data || missing.length) return;
    const env: Record<string, string> = {};
    for (const entry of manifest?.env || []) {
      if (entry.generated && !values[entry.key]) continue; // generated on the server
      const v = valueOf(entry.key, entry.default);
      if (v !== "") env[entry.key] = v;
    }
    onDeploy({ source: data.source.fullName, projectName: (projectName.trim() || defaultName).slice(0, 64), env });
  };

  return (
    <div className="card" style={{ marginBottom: "24px" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", marginBottom: "16px" }}>
        <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
          <div style={{ fontSize: "24px" }} aria-hidden>
            {data?.catalog?.icon || "📦"}
          </div>
          <div>
            <h3 style={{ margin: 0 }}>{data?.catalog?.name || manifest?.name || template}</h3>
            <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "2px" }}>
              <a href={`https://github.com/${data?.source.fullName || template}`} target="_blank" rel="noreferrer">
                github.com/{data?.source.fullName || template}
              </a>
              {data ? ` · branch: ${data.branch}` : ""}
            </div>
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Choose another source
        </button>
      </div>

      {preview.isLoading ? (
        <div style={{ textAlign: "center", padding: "24px" }}>
          <div className="loading-bar" style={{ width: "100px", margin: "0 auto 12px" }}></div>
          <p style={{ color: "var(--text-muted)" }}>Reading syncbay.json…</p>
        </div>
      ) : preview.error ? (
        <div role="alert" style={{ color: "#fca5a5", fontSize: "0.875rem" }}>
          {preview.error.message}
        </div>
      ) : data ? (
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {(data.catalog?.description || manifest?.description) && (
            <p style={{ fontSize: "0.875rem", color: "var(--text-secondary)", margin: 0 }}>{data.catalog?.description || manifest?.description}</p>
          )}

          {data.manifestStatus === "absent" && (
            <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", margin: 0 }}>
              This repository has no <code>syncbay.json</code>. It is deployed as a single service; add databases and variables afterwards.
            </p>
          )}
          {data.manifestError && (
            <div role="alert" style={{ fontSize: "0.8125rem", color: "#fca5a5" }}>
              {data.manifestError}
            </div>
          )}

          {manifest && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "0.8125rem" }}>
              {/* Auto-provisioned services — chips row */}
              <div style={{ padding: "14px 16px", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-sm)", background: "rgba(15,15,31,0.14)" }}>
                <div style={{ fontWeight: 600, marginBottom: "10px", display: "flex", alignItems: "center", gap: "8px" }}>
                  Managed services
                  <span style={{ fontSize: "0.75rem", fontWeight: 400, color: "var(--text-muted)", background: "rgba(99,102,241,0.12)", border: "1px solid rgba(99,102,241,0.25)", borderRadius: "999px", padding: "2px 8px" }}>
                    auto-provisioned
                  </span>
                </div>
                {manifest.services.length === 0 ? (
                  <span style={{ color: "var(--text-muted)" }}>None — single-service deploy</span>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {manifest.services.map((s) => (
                      <div
                        key={`${s.type}-${s.env}`}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          padding: "5px 12px",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "999px",
                          background: SERVICE_COLOR[s.type] ?? "var(--bg-overlay)",
                          fontSize: "0.8125rem",
                          fontWeight: 500,
                        }}
                        title={`env key: ${s.env}`}
                      >
                        <span aria-hidden>{SERVICE_ICON[s.type] ?? "🗄️"}</span>
                        {SERVICE_LABEL[s.type] || s.type}
                        {s.extensions.includes("vector") ? " + pgvector" : ""}
                        <code style={{ fontSize: "0.75rem", opacity: 0.75 }}>{s.env}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {/* App config summary */}
              <div style={{ padding: "10px 16px", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-sm)", background: "rgba(15,15,31,0.14)", display: "flex", gap: "24px", flexWrap: "wrap" }}>
                <span>Port <code>{manifest.port ?? "auto-detected"}</code></span>
                <span>Health check <code>{manifest.healthcheckPath ?? "/health"}</code></span>
              </div>
            </div>
          )}

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="tpl-project-name">Project name</label>
            <input
              id="tpl-project-name"
              className="input"
              placeholder={defaultName}
              value={projectName}
              maxLength={64}
              onChange={(e) => setProjectName(e.target.value)}
            />
          </div>

          {manifest && manifest.env.length > 0 && (
            <fieldset style={{ border: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "12px" }}>
              <legend style={{ fontWeight: 600, marginBottom: "8px" }}>Environment variables</legend>
              {manifest.env.map((entry) => {
                const id = `tpl-env-${entry.key}`;
                const isMissing = touched && missing.includes(entry.key);
                return (
                  <div key={entry.key} className="field" style={{ marginBottom: 0 }}>
                    <label htmlFor={id} style={{ fontFamily: "monospace" }}>
                      {entry.key}
                      {entry.required && !entry.generated ? " *" : ""}
                    </label>
                    <input
                      id={id}
                      className="input"
                      type={entry.secret ? "password" : "text"}
                      autoComplete="off"
                      spellCheck={false}
                      required={entry.required && !entry.generated}
                      aria-invalid={isMissing || undefined}
                      aria-describedby={entry.description ? `${id}-help` : undefined}
                      placeholder={entry.generated ? "Generated securely on deploy" : entry.default ?? ""}
                      value={valueOf(entry.key, entry.generated ? null : entry.default)}
                      onChange={(e) => setValues((v) => ({ ...v, [entry.key]: e.target.value }))}
                      style={{ fontFamily: "monospace", fontSize: "0.875rem", borderColor: isMissing ? "rgba(239,68,68,0.6)" : undefined }}
                    />
                    {entry.description && (
                      <div id={`${id}-help`} style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "4px" }}>
                        {entry.description}
                        {entry.generated ? " · a random 32-byte value is generated if left empty" : ""}
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          )}

          {touched && missing.length > 0 && (
            <div role="alert" style={{ fontSize: "0.8125rem", color: "#fca5a5" }}>
              Fill in the required variable{missing.length === 1 ? "" : "s"}: {missing.join(", ")}
            </div>
          )}

          {/* Provisioning readiness summary */}
          {manifest && !busy && (() => {
            const svcCount = manifest.services.length;
            const serverRequired: string[] = manifest.requiredInputs ?? [];
            // Cross-check: required inputs still unfilled by the user
            const stillMissing = serverRequired.filter((k) => !valueOf(k, null).trim());
            const fullyAuto = svcCount > 0 && serverRequired.length === 0;
            const needsInput = serverRequired.length > 0;
            return (
              <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: "4px" }}>
                {svcCount > 0 && (
                  <span>
                    {svcCount === 1
                      ? "1 managed service will be provisioned automatically before the first deploy."
                      : `${svcCount} managed services will be provisioned automatically before the first deploy.`}
                  </span>
                )}
                {fullyAuto && manifest.env.length > 0 && (
                  <span style={{ color: "var(--text-secondary)" }}>
                    All environment variables are auto-configured — no input required.
                  </span>
                )}
                {needsInput && stillMissing.length > 0 && (
                  <span>
                    <strong style={{ color: "#fbbf24" }}>Action needed:</strong> fill in {stillMissing.length === 1 ? "1 required variable" : `${stillMissing.length} required variables`} above before deploying.
                  </span>
                )}
                {needsInput && stillMissing.length === 0 && (
                  <span style={{ color: "var(--text-secondary)" }}>All required variables are filled in.</span>
                )}
              </div>
            );
          })()}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={disabled || busy || data.manifestStatus === "invalid" || data.manifestStatus === "unreachable"}
            style={{ alignSelf: "flex-start" }}
          >
            {busy
              ? "Provisioning & deploying…"
              : manifest && manifest.services.length > 0
                ? "🚀 Provision & deploy"
                : "🚀 Deploy template"}
          </button>
        </form>
      ) : null}
    </div>
  );
}
