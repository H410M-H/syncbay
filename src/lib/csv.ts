/**
 * Minimal, safe CSV serialization for exports.
 *
 * - RFC 4180 quoting, CRLF line endings, UTF-8 BOM so Excel opens it correctly.
 * - Spreadsheet formula injection: string cells whose first non-whitespace
 *   character is one of `= + - @` (or a tab/CR) are prefixed with `'`, per
 *   OWASP guidance. Numbers are never prefixed, so negative amounts stay numeric.
 * - Dates are ISO 8601 UTC, booleans `true`/`false`, null/undefined empty.
 */

export type CsvValue = string | number | bigint | boolean | Date | null | undefined;

const FORMULA_LEAD = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === "boolean") {
    text = value ? "true" : "false";
  } else if (typeof value === "number" || typeof value === "bigint") {
    text = String(value);
  } else {
    text = value;
    if (FORMULA_LEAD.test(text.trimStart())) text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Serializes header + rows. Rows must already be in header column order. */
export function toCsv(headers: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  const lines = [headers.map((h) => escapeCsvCell(h)).join(",")];
  for (const row of rows) lines.push(row.map((cell) => escapeCsvCell(cell)).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
