import assert from "node:assert";
import { escapeCsvCell, toCsv } from "../src/lib/csv";
import {
  STAFF_CSV_EXPORTS,
  isStaffCsvEntity,
  parseExportRange,
} from "../src/lib/admin/csv-exports";
import { can } from "../src/lib/admin/permissions";

// Serializer: BOM, CRLF, RFC 4180 quoting.
const csv = toCsv(["a", "b"], [[1, 'x,"y"\nz'], [null, true]]);
assert.equal(csv.startsWith("\uFEFFa,b\r\n"), true);
assert.equal(csv.includes('1,"x,""y""\nz"\r\n'), true);
assert.equal(csv.endsWith(",true\r\n"), true);

// Formula injection: string cells escaped, numbers untouched.
for (const bad of ["=cmd", "+cmd", "-cmd", "@cmd", "\t=cmd", "  =cmd", "\r@cmd"]) {
  assert.equal(escapeCsvCell(bad).startsWith("'") || escapeCsvCell(bad).startsWith("\"'"), true, bad);
}
assert.equal(escapeCsvCell(-500), "-500");
assert.equal(escapeCsvCell(new Date("2026-12-28T21:00:00.000Z")), "2026-12-28T21:00:00.000Z");
assert.equal(escapeCsvCell("plain"), "plain");

// Entities: exactly the Phase 1 five; newsletter/abuse excluded.
assert.deepEqual(Object.keys(STAFF_CSV_EXPORTS).sort(), [
  "credit-transactions", "invoices", "staff-audit", "usage-summary", "workspaces",
]);
assert.equal(isStaffCsvEntity("newsletter-subscribers"), false);
assert.equal(isStaffCsvEntity("abuse-reports"), false);
assert.equal(isStaffCsvEntity("workspaces"), true);

// Allowlist: no banned/secret/PII columns anywhere; Polar IDs only in credits.
const banned = [
  "password", "totp", "token", "secret", "connection_url", "env", "header", "body",
  "metadata", "reason", "ip", "email", "last4", "stripe", "note",
];
const bannedExact = ["connection_url", "user_agent", "readonly_connection_url"];
for (const [entity, def] of Object.entries(STAFF_CSV_EXPORTS)) {
  for (const col of def.columns) {
    for (const word of banned) assert.equal(col.split("_").includes(word), false, `${entity}.${col} contains ${word}`);
    assert.equal(bannedExact.includes(col), false, `${entity}.${col}`);
    if (col.startsWith("polar_")) assert.equal(entity, "credit-transactions", `${entity}.${col}`);
  }
}

// Permissions: billing entities need billing.read, audit needs audit.read.
assert.equal(can("BILLING", STAFF_CSV_EXPORTS.invoices.permission), true);
assert.equal(can("MODERATOR", STAFF_CSV_EXPORTS.invoices.permission), false);
assert.equal(can("ADMIN", STAFF_CSV_EXPORTS["staff-audit"].permission), true);
assert.equal(can("SUPPORT", STAFF_CSV_EXPORTS["staff-audit"].permission), false);

// Range parsing: default 90d when required, none when optional, caps enforced.
const now = new Date("2026-12-28T00:00:00.000Z");
const required = parseExportRange(new URLSearchParams(), true, now);
assert.equal("range" in required && required.range?.to.getTime(), now.getTime());
const optional = parseExportRange(new URLSearchParams(), false, now);
assert.equal("range" in optional && optional.range, null);
assert.equal("error" in parseExportRange(new URLSearchParams("from=nope"), true, now), true);
assert.equal(
  "error" in parseExportRange(new URLSearchParams("from=2025-01-01&to=2026-12-28"), true, now),
  true
);

console.log("staff csv exports ok");
