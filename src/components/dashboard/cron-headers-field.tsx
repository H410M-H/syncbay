"use client";

export interface CronHeaderRow {
  name: string;
  value: string;
}

export function cronHeaderRowsToRecord(rows: CronHeaderRow[]): Record<string, string> | undefined {
  const entries = rows
    .map((r) => [r.name.trim(), r.value] as const)
    .filter(([name, value]) => name.length > 0 && value.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Header name/value rows for cron creation. Values are write-only: password
 * inputs, never rendered back after save (list APIs return names only). */
export function CronHeadersField({
  rows,
  onChange,
}: {
  rows: CronHeaderRow[];
  onChange: (rows: CronHeaderRow[]) => void;
}) {
  const update = (i: number, patch: Partial<CronHeaderRow>) =>
    onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <div>
      <label style={{ fontSize: "0.8rem", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>
        Headers (optional, e.g. Authorization)
      </label>
      {rows.map((row, i) => (
        <div key={i} style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <input
            type="text"
            value={row.name}
            onChange={(e) => update(i, { name: e.target.value })}
            placeholder="Header name"
            className="input"
            style={{ flex: 1 }}
            autoComplete="off"
          />
          <input
            type="password"
            value={row.value}
            onChange={(e) => update(i, { value: e.target.value })}
            placeholder="Value (stored, never shown again)"
            className="input"
            style={{ flex: 2 }}
            autoComplete="new-password"
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onChange(rows.filter((_, idx) => idx !== i))}
            aria-label="Remove header"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        style={{ fontSize: "0.75rem" }}
        onClick={() => onChange([...rows, { name: "", value: "" }])}
      >
        ＋ Add header
      </button>
      <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "4px" }}>
        Header values are sent with each run and are never displayed after saving — only header names are listed.
      </div>
    </div>
  );
}
