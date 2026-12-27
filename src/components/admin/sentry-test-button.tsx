"use client";

/**
 * Super-admin-only button that fires the guarded Sentry ingestion test
 * (`POST /api/internal/sentry-test`) same-origin with the signed-in session,
 * so no DevTools console or cron secret is needed. The endpoint enforces
 * SUPER_ADMIN server-side; this component only hides the card from other
 * staff roles. Shows the returned event id so ingestion + PII scrubbing can
 * be confirmed in the Sentry UI.
 */

import { useState } from "react";
import { useStaff } from "@/components/admin/staff-context";
import styles from "@/components/admin/admin.module.css";

type Result =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "ok"; eventId: string }
  | { kind: "error"; message: string };

export function SentryTestButton() {
  const staff = useStaff();
  const [result, setResult] = useState<Result>({ kind: "idle" });

  if (staff.role !== "SUPER_ADMIN") return null;

  async function fire() {
    setResult({ kind: "busy" });
    try {
      const res = await fetch("/api/internal/sentry-test", { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; eventId?: string; error?: string }
        | null;
      if (res.ok && body?.ok && body.eventId) {
        setResult({ kind: "ok", eventId: body.eventId });
      } else {
        setResult({
          kind: "error",
          message: body?.error ?? `Request failed (${res.status})`,
        });
      }
    } catch {
      setResult({ kind: "error", message: "Network error — test event not sent." });
    }
  }

  return (
    <section className={`card ${styles.section}`} aria-labelledby="diagnostics-title">
      <h2 id="diagnostics-title" className={styles.sectionTitle}>
        Diagnostics
      </h2>
      <div className={styles.row} style={{ gap: "12px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void fire()}
          disabled={result.kind === "busy"}
        >
          {result.kind === "busy" ? "Sending test event…" : "Send Sentry test event"}
        </button>
        <span className={styles.muted}>
          Captures one labelled, PII-scrubbed test error via the guarded trigger.
        </span>
      </div>
      {result.kind === "ok" && (
        <p role="status" style={{ marginTop: "10px" }}>
          Test event sent. Event ID{" "}
          <span className={styles.mono}>{result.eventId}</span> — confirm it in the
          Sentry UI and check scrubbing, then resolve it there.
        </p>
      )}
      {result.kind === "error" && (
        <div role="alert" className={styles.callout} style={{ marginTop: "10px" }}>
          {result.message}
        </div>
      )}
    </section>
  );
}
