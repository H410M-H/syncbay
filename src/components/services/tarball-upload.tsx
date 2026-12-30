"use client";

/**
 * Prebuilt standalone tarball upload + deploy for one service.
 * OWNER/ADMIN only (enforced server-side in data.createTarballUpload).
 * Uploading flips the service to sourceType "prebuilt-tarball"; the
 * artifact is deleted after ACTIVE, so every deploy needs a fresh upload.
 */
import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc-client";
import { pushToast } from "@/components/ui/toast";

export function TarballUpload({ serviceId, onDeployed }: { serviceId: string; onDeployed?: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [commitSha, setCommitSha] = useState("");
  const [nodeMajor, setNodeMajor] = useState(22);
  const [arch, setArch] = useState<"amd64" | "arm64">("amd64");
  const [busy, setBusy] = useState(false);
  const createUpload = trpc.data.createTarballUpload.useMutation();
  const trigger = trpc.deployment.trigger.useMutation();

  async function uploadAndDeploy() {
    if (!file) { pushToast("error", "Choose a standalone .tar.gz first."); return; }
    if (!/^[0-9a-f]{7,64}$/i.test(commitSha.trim())) { pushToast("error", "Commit SHA must be 7-64 hex characters."); return; }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const checksumSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const up: any = await createUpload.mutateAsync({
        serviceId, sizeBytes: file.size, checksumSha256,
        commitSha: commitSha.trim().toLowerCase(), nodeMajor, arch,
      });
      const res = await fetch(up.uploadUrl, { method: "PUT", headers: up.requiredHeaders, body: buf });
      if (!res.ok) throw new Error(`Upload failed (HTTP ${res.status})`);
      await trigger.mutateAsync({ serviceId, commitMessage: `Prebuilt tarball ${commitSha.trim().slice(0, 12)}` });
      pushToast("success", "Tarball uploaded; deployment triggered.");
      setFile(null);
      onDeployed?.();
    } catch (err: any) {
      pushToast("error", err?.message || "Tarball upload/deploy failed");
    } finally { setBusy(false); }
  }

  return (
    <div className="card" id="prebuilt-tarball" style={{ padding: "24px" }}>
      <h2 style={{ fontSize: "1.15rem", margin: "0 0 8px" }}>Prebuilt tarball deploy</h2>
      <p style={{ color: "var(--text-secondary)", margin: "0 0 16px", lineHeight: 1.6 }}>
        Upload a Next.js standalone <code>.tar.gz</code> (containing <code>server.js</code>,{" "}
        <code>.next/static/</code>, <code>public/</code>; max 512 MiB). No build runs on the
        runner. Uploading switches this service to the prebuilt-tarball source; the artifact is
        deleted after a successful deploy, so each deploy needs a fresh upload. OWNER/ADMIN only.
      </p>
      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
        <input ref={fileRef} type="file" accept=".tar.gz,.tgz,application/gzip" hidden
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
          {file ? file.name : "Choose .tar.gz"}
        </button>
        <input className="input" placeholder="Commit SHA" value={commitSha}
          onChange={(e) => setCommitSha(e.target.value)} style={{ width: "220px" }} disabled={busy} />
        <select className="input" value={nodeMajor} disabled={busy}
          onChange={(e) => setNodeMajor(Number(e.target.value))} aria-label="Node major">
          {[18, 20, 22, 24].map((n) => <option key={n} value={n}>Node {n}</option>)}
        </select>
        <select className="input" value={arch} disabled={busy}
          onChange={(e) => setArch(e.target.value as "amd64" | "arm64")} aria-label="Architecture">
          <option value="amd64">amd64</option>
          <option value="arm64">arm64</option>
        </select>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !file}
          onClick={() => void uploadAndDeploy()}>
          {busy ? "Uploading…" : "Upload & Deploy"}
        </button>
      </div>
    </div>
  );
}
