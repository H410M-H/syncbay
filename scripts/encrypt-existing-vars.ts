/**
 * Backfill: encrypt legacy plaintext secrets at rest.
 *
 * Covers EnvironmentVariable.value, DatabaseInstance
 * connectionUrl / readonlyConnectionUrl, and Account
 * access_token / refresh_token / id_token rows written before encryption
 * landed. Already-encrypted rows (prefix "v1:") are skipped — idempotent.
 *
 * Dry-run by default (counts only, never logs values):
 *   VAR_ENCRYPTION_KEY=<64-hex> npx tsx scripts/encrypt-existing-vars.ts
 * Live run (explicit opt-in only, after dry-run counts are reviewed):
 *   VAR_ENCRYPTION_KEY=<64-hex> npx tsx scripts/encrypt-existing-vars.ts --apply
 */

import { encrypt, isEncrypted } from "../src/lib/crypto/env-encryption";

export interface BackfillCounts {
  scanned: number;
  plaintext: number;
  alreadyEncrypted: number;
  empty: number;
}

export function emptyCounts(): BackfillCounts {
  return { scanned: 0, plaintext: 0, alreadyEncrypted: 0, empty: 0 };
}

/** Classify one stored value without exposing it. */
export function classifyValue(value: string | null | undefined): "plaintext" | "encrypted" | "empty" {
  if (value === null || value === undefined || value === "") return "empty";
  return isEncrypted(value) ? "encrypted" : "plaintext";
}

export function tally(counts: BackfillCounts, value: string | null | undefined): void {
  counts.scanned++;
  const kind = classifyValue(value);
  if (kind === "plaintext") counts.plaintext++;
  else if (kind === "encrypted") counts.alreadyEncrypted++;
  else counts.empty++;
}

export interface DbUrlRow {
  id: string;
  connectionUrl: string;
  readonlyConnectionUrl: string | null;
}

/**
 * Pure plan for DatabaseInstance rows: which fields need encrypting.
 * Returns ids + field names only — never values — so it is safe to log/test.
 */
export function planDatabaseUrlBackfill(rows: DbUrlRow[]): {
  updates: { id: string; fields: ("connectionUrl" | "readonlyConnectionUrl")[] }[];
  connectionUrl: BackfillCounts;
  readonlyConnectionUrl: BackfillCounts;
} {
  const connectionUrl = emptyCounts();
  const readonlyConnectionUrl = emptyCounts();
  const updates: { id: string; fields: ("connectionUrl" | "readonlyConnectionUrl")[] }[] = [];
  for (const row of rows) {
    tally(connectionUrl, row.connectionUrl);
    tally(readonlyConnectionUrl, row.readonlyConnectionUrl);
    const fields: ("connectionUrl" | "readonlyConnectionUrl")[] = [];
    if (classifyValue(row.connectionUrl) === "plaintext") fields.push("connectionUrl");
    if (classifyValue(row.readonlyConnectionUrl) === "plaintext") fields.push("readonlyConnectionUrl");
    if (fields.length > 0) updates.push({ id: row.id, fields });
  }
  return { updates, connectionUrl, readonlyConnectionUrl };
}

export interface AccountTokenRow {
  id: string;
  access_token: string | null;
  refresh_token: string | null;
  id_token: string | null;
}

export type AccountTokenField = "access_token" | "refresh_token" | "id_token";

/** Pure plan for Account token rows: ids + field names only, never values. */
export function planAccountTokenBackfill(rows: AccountTokenRow[]): {
  updates: { id: string; fields: AccountTokenField[] }[];
  access_token: BackfillCounts;
  refresh_token: BackfillCounts;
  id_token: BackfillCounts;
} {
  const counts: Record<AccountTokenField, BackfillCounts> = {
    access_token: emptyCounts(),
    refresh_token: emptyCounts(),
    id_token: emptyCounts(),
  };
  const updates: { id: string; fields: AccountTokenField[] }[] = [];
  for (const row of rows) {
    const fields: AccountTokenField[] = [];
    for (const field of ["access_token", "refresh_token", "id_token"] as const) {
      tally(counts[field], row[field]);
      if (classifyValue(row[field]) === "plaintext") fields.push(field);
    }
    if (fields.length > 0) updates.push({ id: row.id, fields });
  }
  return { updates, ...counts };
}

function formatCounts(label: string, c: BackfillCounts): string {
  return `${label}: scanned=${c.scanned} plaintext=${c.plaintext} alreadyEncrypted=${c.alreadyEncrypted} empty=${c.empty}`;
}

async function main() {
  const apply = process.argv.includes("--apply");
  // Imported lazily so tests can import the pure plan helpers without a DB.
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const vars = await db.environmentVariable.findMany({ select: { id: true, value: true } });
    const varCounts = emptyCounts();
    for (const v of vars) tally(varCounts, v.value);
    console.log(formatCounts("EnvironmentVariable.value", varCounts));

    const dbs = await db.databaseInstance.findMany({
      select: { id: true, connectionUrl: true, readonlyConnectionUrl: true },
    });
    const plan = planDatabaseUrlBackfill(dbs);
    console.log(formatCounts("DatabaseInstance.connectionUrl", plan.connectionUrl));
    console.log(formatCounts("DatabaseInstance.readonlyConnectionUrl", plan.readonlyConnectionUrl));

    const accounts = await db.account.findMany({
      select: { id: true, access_token: true, refresh_token: true, id_token: true },
    });
    const accountPlan = planAccountTokenBackfill(accounts);
    console.log(formatCounts("Account.access_token", accountPlan.access_token));
    console.log(formatCounts("Account.refresh_token", accountPlan.refresh_token));
    console.log(formatCounts("Account.id_token", accountPlan.id_token));

    if (!apply) {
      console.log("Dry-run only — no rows changed. Re-run with --apply to encrypt plaintext rows.");
      return;
    }

    let encryptedVars = 0;
    for (const v of vars) {
      if (classifyValue(v.value) !== "plaintext") continue;
      await db.environmentVariable.update({ where: { id: v.id }, data: { value: encrypt(v.value) } });
      encryptedVars++;
    }
    let encryptedDbFields = 0;
    const byId = new Map(dbs.map((d) => [d.id, d]));
    for (const u of plan.updates) {
      const row = byId.get(u.id)!;
      const data: { connectionUrl?: string; readonlyConnectionUrl?: string } = {};
      for (const field of u.fields) {
        const value = row[field];
        if (value) data[field] = encrypt(value);
      }
      await db.databaseInstance.update({ where: { id: u.id }, data });
      encryptedDbFields += u.fields.length;
    }
    let encryptedTokenFields = 0;
    const accountById = new Map(accounts.map((a) => [a.id, a]));
    for (const u of accountPlan.updates) {
      const row = accountById.get(u.id)!;
      const data: Partial<Record<AccountTokenField, string>> = {};
      for (const field of u.fields) {
        const value = row[field];
        if (value) data[field] = encrypt(value);
      }
      await db.account.update({ where: { id: u.id }, data });
      encryptedTokenFields += u.fields.length;
    }
    console.log(
      `Done: ${encryptedVars} env vars encrypted, ${encryptedDbFields} database URL fields encrypted, ${encryptedTokenFields} account token fields encrypted.`
    );
  } finally {
    await db.$disconnect();
  }
}

// Only run when executed directly, not when imported by tests.
const isDirectRun = process.argv[1]?.endsWith("encrypt-existing-vars.ts") ?? false;
if (isDirectRun) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : "backfill failed");
    process.exit(1);
  });
}
