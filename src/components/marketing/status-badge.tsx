"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";

type Overall = "operational" | "degraded" | "outage" | "partial";

const LABELS: Record<Overall, { text: string; color: string; dot: string }> = {
  operational: { text: "All systems operational", color: "#34d399", dot: "#34d399" },
  degraded: { text: "Degraded performance", color: "#fbbf24", dot: "#fbbf24" },
  partial: { text: "Partially degraded", color: "#fbbf24", dot: "#fbbf24" },
  outage: { text: "Platform outage", color: "#f87171", dot: "#f87171" },
};

/**
 * Live footer status badge. Reads the same public /api/status payload as
 * the /status page; if the check itself fails it says so instead of
 * claiming everything is fine.
 */
export function StatusBadge() {
  const [overall, setOverall] = useState<Overall | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/status")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { overall?: Overall }) => {
        if (cancelled) return;
        if (data.overall && data.overall in LABELS) setOverall(data.overall);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const label = overall
    ? LABELS[overall]
    : failed
      ? { text: "Status unavailable — check /status", color: "#94a3b8", dot: "#64748b" }
      : { text: "Checking platform status…", color: "#94a3b8", dot: "#64748b" };

  return (
    <Link
      href="/status"
      aria-label={`Platform status: ${label.text}. Open the status page.`}
      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-mono font-bold transition-colors hover:text-white"
      style={{
        background: "rgba(15, 15, 30, 0.14)",
        border: `1px solid ${label.dot}55`,
        color: label.color,
      }}
    >
      <span
        className="w-2 h-2 rounded-full animate-pulse"
        style={{ background: label.dot, boxShadow: `0 0 8px ${label.dot}` }}
      />
      <span>{label.text}</span>
    </Link>
  );
}
