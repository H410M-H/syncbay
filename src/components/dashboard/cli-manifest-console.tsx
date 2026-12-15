"use client";

import React, { useState } from "react";
import { generateStarterManifest, generateGitHubWorkflow } from "@/lib/manifest/parser";

interface CliManifestConsoleProps {
  projectName: string;
}

export function CliManifestConsole({ projectName }: CliManifestConsoleProps) {
  const [copiedSection, setCopiedSection] = useState<string | null>(null);

  const manifestJson = JSON.stringify(generateStarterManifest(projectName), null, 2);
  const githubWorkflow = generateGitHubWorkflow(projectName);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedSection(id);
    setTimeout(() => setCopiedSection(null), 2000);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px", fontFamily: "var(--font-mono)", fontSize: "0.75rem" }}>
      {/* CLI Quickstart Banner */}
      <div
        style={{
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-lg)",
          background: "linear-gradient(135deg, var(--bg-elevated), var(--bg-overlay))",
          padding: "20px",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                <span style={{ color: "var(--brand-accent)", fontSize: "1rem" }}>⚡</span>
                <h3 style={{ fontSize: "0.8125rem", fontWeight: 700, color: "var(--text-primary)", textTransform: "uppercase", letterSpacing: "0.08em", margin: 0 }}>
                  Syncbay Developer CLI (`syncbay`)
                </h3>
              </div>
              <p style={{ color: "var(--text-muted)", fontSize: "0.75rem", margin: 0 }}>
                Deploy from any terminal, inspect container logs, and automate builds via CI/CD.
              </p>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  background: "#000",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-sm)",
                  padding: "6px 12px",
                  color: "var(--text-secondary)",
                }}
              >
                <span style={{ color: "var(--text-muted)", marginRight: "8px" }}>$</span>
                <code>npm install -g syncbay</code>
              </div>
              <button
                type="button"
                onClick={() => copyToClipboard("npm install -g syncbay", "npm")}
                className="btn btn-primary btn-sm"
              >
                {copiedSection === "npm" ? "Copied!" : "Copy"}
              </button>
            </div>
          </div>

          {/* Common Commands Grid */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
              gap: "10px",
              marginTop: "4px",
              paddingTop: "16px",
              borderTop: "1px solid var(--border-subtle)",
            }}
          >
            {[
              { cmd: "$ syncbay up", desc: "Deploy current directory to edge" },
              { cmd: "$ syncbay logs web", desc: "Stream real-time container logs" },
              { cmd: "$ syncbay init", desc: "Generate syncbay.json manifest" },
            ].map(({ cmd, desc }) => (
              <div
                key={cmd}
                style={{
                  padding: "10px",
                  borderRadius: "var(--radius-sm)",
                  background: "rgba(0,0,0,0.5)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ color: "var(--brand-accent)", fontWeight: 700, marginBottom: "2px" }}>{cmd}</div>
                <div style={{ color: "var(--text-muted)", fontSize: "0.6875rem" }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Manifest & GitHub Actions Panels */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "24px" }}>
        {/* syncbay.json Manifest */}
        <div
          style={{
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-lg)",
            background: "var(--bg-elevated)",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span>📄</span>
              <span style={{ fontWeight: 700, color: "var(--text-primary)", fontSize: "0.75rem" }}>syncbay.json Manifest</span>
            </div>
            <button
              type="button"
              onClick={() => copyToClipboard(manifestJson, "manifest")}
              className="btn btn-secondary btn-sm"
              style={{ fontSize: "0.6875rem" }}
            >
              {copiedSection === "manifest" ? "Copied!" : "Copy JSON"}
            </button>
          </div>
          <pre
            style={{
              flex: 1,
              background: "#000",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
              padding: "12px",
              fontSize: "0.6875rem",
              color: "var(--text-secondary)",
              overflowX: "auto",
              margin: 0,
              minHeight: "180px",
            }}
          >
            {manifestJson}
          </pre>
        </div>

        {/* GitHub Actions CI/CD Workflow */}
        <div
          style={{
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-lg)",
            background: "var(--bg-elevated)",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span>⚙️</span>
              <span style={{ fontWeight: 700, color: "var(--text-primary)", fontSize: "0.75rem" }}>.github/workflows/syncbay-deploy.yml</span>
            </div>
            <button
              type="button"
              onClick={() => copyToClipboard(githubWorkflow, "workflow")}
              className="btn btn-secondary btn-sm"
              style={{ fontSize: "0.6875rem" }}
            >
              {copiedSection === "workflow" ? "Copied!" : "Copy YAML"}
            </button>
          </div>
          <pre
            style={{
              flex: 1,
              background: "#000",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-sm)",
              padding: "12px",
              fontSize: "0.6875rem",
              color: "var(--text-secondary)",
              overflowX: "auto",
              margin: 0,
              minHeight: "180px",
            }}
          >
            {githubWorkflow}
          </pre>
        </div>
      </div>

      {/* OpenAPI Platform Link */}
      <div
        style={{
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-lg)",
          background: "var(--bg-elevated)",
          padding: "16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <span style={{ fontWeight: 700, color: "var(--text-primary)", fontSize: "0.8125rem" }}>Syncbay Public OpenAPI 3.1 Platform</span>
          <p style={{ color: "var(--text-muted)", fontSize: "0.6875rem", margin: "2px 0 0 0" }}>
            Automate infrastructure via REST API with Workspace API Tokens
          </p>
        </div>
        <a
          href="/api/v1/openapi.json"
          target="_blank"
          rel="noreferrer"
          className="btn btn-secondary btn-sm"
          style={{ color: "var(--brand-accent)", fontSize: "0.75rem" }}
        >
          View openapi.json ↗
        </a>
      </div>
    </div>
  );
}
