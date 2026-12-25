export default function DashboardLoading() {
  return (
    <div style={{ textAlign: "center", padding: "64px 24px" }} role="status" aria-label="Loading dashboard">
      <div className="loading-bar" style={{ width: "200px", margin: "0 auto 16px" }} />
      <p style={{ color: "var(--text-muted)" }}>Loading…</p>
    </div>
  );
}
