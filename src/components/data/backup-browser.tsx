"use client";

/**
 * Backup browser for a single service in the Data view.
 * Queries data.listBackups, shows a table with a Restore button (OWNER/ADMIN only).
 */

import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc-client";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToasts, ToastStack } from "@/components/ui/toast";
import { formatBytes, formatDate, errorText } from "./format";
import styles from "./data.module.css";

interface Props {
  serviceId: string;
  serviceName: string;
  /** True when the current user may request a restore (OWNER or ADMIN). */
  canRestore: boolean;
}

export function BackupBrowser({ serviceId, serviceName, canRestore }: Props) {
  const { data, isLoading, error } = trpc.data.listBackups.useQuery(
    { serviceId },
    { retry: false, refetchOnWindowFocus: false }
  );
  const { toasts, push, dismiss } = useToasts();
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const createUpload = trpc.data.createRestoreUpload.useMutation();
  async function uploadDump(file: File) {
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const checksumSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const up = await createUpload.mutateAsync({ serviceId, sizeBytes: file.size, checksumSha256 });
      const res = await fetch(up.uploadUrl, { method: "PUT", headers: up.requiredHeaders, body: buf });
      if (!res.ok) throw new Error(`Upload failed (HTTP ${res.status})`);
      setPendingKey(up.backupKey);
      push("info", "Dump uploaded. Confirm restore to apply it.");
    } catch (err) { push("error", errorText(err)); } finally { setUploading(false); }
  }
  const uploadControl = canRestore ? (
    <>
      <input ref={fileRef} type="file" accept=".sql.gz,application/gzip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadDump(f); e.target.value = ""; }} />
      <button type="button" className="btn btn-sm" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? "Uploading…" : "Upload dump & restore"}</button>
    </>
  ) : null;
  const restore = trpc.data.restoreBackup.useMutation({
    onSuccess: (res) => {
      push("info", res.message);
      setPendingKey(null);
    },
    onError: (err) => {
      push("error", errorText(err));
    },
  });

  if (isLoading) {
    return (
      <div className={`card ${styles.resource}`}>
        <p className={styles.muted}>Loading backups for {serviceName}…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className={`card ${styles.resource}`}>
        <p className={styles.error}>Failed to load backups: {errorText(error)}</p>
      </div>
    );
  }

  if (!data || !data.configured) {
    return (
      <div className={`card ${styles.resource}`}>
        <div className={styles.resourceHead}>
          <p className={styles.resourceName}>
            <span aria-hidden="true">💾</span> {serviceName}
          </p>
        </div>
        <p className={styles.muted}>
          Backups not configured. Set <code>R2_BACKUP_BUCKET</code> (and <code>R2_ENDPOINT</code>,{" "}
          <code>R2_ACCESS_KEY_ID</code>, <code>R2_SECRET_ACCESS_KEY</code>) to enable automatic backups.
        </p>
      </div>
    );
  }

  if (data.backups.length === 0) {
    return (
      <>
      <div className={`card ${styles.resource}`}>
        <div className={styles.resourceHead}>
          <p className={styles.resourceName}>
            <span aria-hidden="true">💾</span> {serviceName}
          </p>
        </div>
        <p className={styles.muted}>No backups yet for {serviceName}. Upload a .sql.gz dump to restore it (empty target only).</p>
        {uploadControl}
      </div>
      <ConfirmDialog open={pendingKey !== null} title="Restore uploaded dump?" description={<p style={{ margin: 0 }}>Restoring will overwrite the current database contents of <strong>{serviceName}</strong>. Logged; cannot be automatically undone.</p>} confirmLabel="Request restore" danger busy={restore.isPending} error={restore.error ? errorText(restore.error) : null} onConfirm={() => { if (pendingKey) restore.mutate({ serviceId, backupKey: pendingKey }); }} onCancel={() => { if (!restore.isPending) setPendingKey(null); }} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </>);
  }

  return (
    <>
      <div className={`card ${styles.resource}`}>
        <div className={styles.resourceHead}>
          <p className={styles.resourceName}>
            <span aria-hidden="true">💾</span> {serviceName}
          </p>
          <span className={styles.muted}>{data.backups.length} backup{data.backups.length === 1 ? "" : "s"}</span>{uploadControl}
        </div>
        <div className={styles.tableScroll}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8125rem" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--text-muted)" }}>
                <th style={{ textAlign: "left", padding: "6px 8px", fontWeight: 600 }}>Date</th>
                <th style={{ textAlign: "right", padding: "6px 8px", fontWeight: 600 }}>Size</th>
                <th style={{ textAlign: "right", padding: "6px 8px", fontWeight: 600 }}>Key</th>
                {canRestore && <th style={{ padding: "6px 8px" }} />}
              </tr>
            </thead>
            <tbody>
              {data.backups.map((backup) => (
                <tr key={backup.key} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                  <td style={{ padding: "7px 8px", whiteSpace: "nowrap" }}>{formatDate(backup.createdAt)}</td>
                  <td style={{ padding: "7px 8px", textAlign: "right", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                    {formatBytes(backup.size)}
                  </td>
                  <td className={styles.cell} style={{ padding: "7px 8px", textAlign: "right", maxWidth: "280px" }}>
                    {backup.key.split("/").pop() ?? backup.key}
                  </td>
                  {canRestore && (
                    <td style={{ padding: "7px 8px", textAlign: "right", whiteSpace: "nowrap" }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setPendingKey(backup.key)}
                        disabled={restore.isPending}
                      >
                        Restore
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={pendingKey !== null}
        title="Request backup restore?"
        description={
          <p style={{ margin: 0 }}>
            Restoring will overwrite the current database contents of <strong>{serviceName}</strong>. This action is
            logged and cannot be automatically undone.
          </p>
        }
        confirmLabel="Request restore"
        danger
        busy={restore.isPending}
        error={restore.error ? errorText(restore.error) : null}
        onConfirm={(_value) => {
          if (pendingKey) restore.mutate({ serviceId, backupKey: pendingKey });
        }}
        onCancel={() => {
          if (!restore.isPending) setPendingKey(null);
        }}
      />

      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
