"use client";

import Link from "next/link";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="empty-state card" style={{ padding: "48px 24px", textAlign: "center" }} role="alert">
      <h2 style={{ fontSize: "1.25rem", marginBottom: "8px" }}>Dashboard hit an error</h2>
      <p style={{ color: "var(--text-secondary)", maxWidth: "520px", margin: "0 auto 20px", overflowWrap: "anywhere" }}>
        {error.message || "Something went wrong loading this page."}
      </p>
      <div className="btn-row" style={{ justifyContent: "center" }}>
        <button type="button" className="btn btn-primary" onClick={reset}>
          Try again
        </button>
        <Link href="/dashboard" className="btn btn-secondary">
          Back to overview
        </Link>
      </div>
    </div>
  );
}
