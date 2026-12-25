"use client";

/** Shared loading / error / empty presentation so query failures never render as empty data. */
export function QueryState({
  isLoading,
  error,
  isEmpty,
  loadingLabel = "Loading…",
  emptyTitle = "Nothing here yet",
  emptyDescription,
  onRetry,
}: {
  isLoading?: boolean;
  error?: { message?: string } | null;
  isEmpty?: boolean;
  loadingLabel?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  onRetry?: () => void;
}) {
  if (isLoading) {
    return (
      <div style={{ textAlign: "center", padding: "64px 24px" }} role="status">
        <div className="loading-bar" style={{ width: "200px", margin: "0 auto 16px" }} />
        <p style={{ color: "var(--text-muted)" }}>{loadingLabel}</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="empty-state card" style={{ padding: "48px 24px", textAlign: "center" }} role="alert">
        <h3 style={{ fontSize: "1.25rem", marginBottom: "8px" }}>Couldn’t load this</h3>
        <p style={{ color: "var(--text-secondary)", maxWidth: "520px", margin: "0 auto 20px", overflowWrap: "anywhere" }}>
          {error.message || "Something went wrong. Check your connection and try again."}
        </p>
        {onRetry && (
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }
  if (isEmpty) {
    return (
      <div className="empty-state card" style={{ padding: "48px 24px", textAlign: "center" }}>
        <h3 style={{ fontSize: "1.25rem", marginBottom: "8px" }}>{emptyTitle}</h3>
        {emptyDescription && (
          <p style={{ color: "var(--text-secondary)", maxWidth: "480px", margin: "0 auto" }}>{emptyDescription}</p>
        )}
      </div>
    );
  }
  return null;
}
