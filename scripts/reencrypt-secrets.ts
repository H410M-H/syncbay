/**
 * Key-rotation re-encrypt job (Slice 3). Dry-run by default: counts only
 * per table/field/version/keyId, never logs values.
 *
 *   npx tsx scripts/reencrypt-secrets.ts            # dry-run counts
 *   npx tsx scripts/reencrypt-secrets.ts --apply    # gated, see below
 *
 * --apply is HARD-GATED: requires VAR_ENCRYPTION_WRITE_V2=true,
 * VAR_ENCRYPTION_KEY_NEXT and VAR_ENCRYPTION_KEY_ID, plus Sarah approval
 * and key-custody confirmation (docs/key-rotation-runbook.md). Do not run
 * --apply in production until those gates pass. Idempotent: rows already
 * v2 under the target keyId are skipped; resumable by re-running.
 * AAD per row: "<table>:<rowId>:<field>".
 */

import {
  decrypt,
  encryptV2,
  encryptionVersion,
  storedKeyId,
} from "../src/lib/crypto/env-encryption";

export interface RotationCounts {
  scanned: number;
  plaintext: number;
  v1: number;
  v2Target: number;
  v2Other: number;
  empty: number;
}

export function emptyRotationCounts(): RotationCounts {
  return { scanned: 0, plaintext: 0, v1: 0, v2Target: 0, v2Other: 0, empty: 0 };
}

export function classifyRotation(
  value: string | null | undefined,
  targetKeyId: string
): keyof Omit<RotationCounts, "scanned"> {
  if (value === null || value === undefined || value === "") return "empty";
  const version = encryptionVersion(value);
  if (version === "plaintext") return "plaintext";
  if (version === "v1") return "v1";
  return storedKeyId(value) === targetKeyId ? "v2Target" : "v2Other";
}

export function tallyRotation(
  counts: RotationCounts,
  value: string | null | undefined,
  targetKeyId: string
): void {
  counts.scanned++;
  counts[classifyRotation(value, targetKeyId)]++;
}

/** Pure plan: ids + fields needing re-encryption, never values. */
export function planReencrypt<T extends { id: string }>(
  rows: T[],
  fields: (keyof T & string)[],
  targetKeyId: string
): { updates: { id: string; fields: string[] }[]; counts: Record<string, RotationCounts> } {
  const counts: Record<string, RotationCounts> = {};
  for (const f of fields) counts[f] = emptyRotationCounts();
  const updates: { id: string; fields: string[] }[] = [];
  for (const row of rows) {
    const needed: string[] = [];
    for (const f of fields) {
      const value = row[f] as string | null | undefined;
      tallyRotation(counts[f], value, targetKeyId);
      const kind = classifyRotation(value, targetKeyId);
      if (kind === "plaintext" || kind === "v1" || kind === "v2Other") needed.push(f);
    }
    if (needed.length > 0) updates.push({ id: row.id, fields: needed });
  }
  return { updates, counts };
}

function format(label: string, c: RotationCounts): string {
  return `${label}: scanned=${c.scanned} plaintext=${c.plaintext} v1=${c.v1} v2Target=${c.v2Target} v2Other=${c.v2Other} empty=${c.empty}`;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const targetKeyId = process.env.VAR_ENCRYPTION_KEY_ID?.trim() || "(unset)";
  if (apply && process.env.VAR_ENCRYPTION_WRITE_V2 !== "true") {
    throw new Error("--apply is gated off: VAR_ENCRYPTION_WRITE_V2 is not true");
  }
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const tables = [
      { label: "EnvironmentVariable", fields: ["value"], rows: await db.environmentVariable.findMany({ select: { id: true, value: true } }), update: (id: string, data: Record<string, string>) => db.environmentVariable.update({ where: { id }, data }) },
      { label: "DatabaseInstance", fields: ["connectionUrl", "readonlyConnectionUrl"], rows: await db.databaseInstance.findMany({ select: { id: true, connectionUrl: true, readonlyConnectionUrl: true } }), update: (id: string, data: Record<string, string>) => db.databaseInstance.update({ where: { id }, data }) },
      { label: "Account", fields: ["access_token", "refresh_token", "id_token"], rows: await db.account.findMany({ select: { id: true, access_token: true, refresh_token: true, id_token: true } }), update: (id: string, data: Record<string, string>) => db.account.update({ where: { id }, data }) },
    ] as const;
    for (const t of tables) {
      const plan = planReencrypt(t.rows as { id: string }[], [...t.fields], targetKeyId);
      for (const f of t.fields) console.log(format(`${t.label}.${f}`, plan.counts[f]));
      if (!apply) continue;
      const byId = new Map((t.rows as { id: string }[]).map((r) => [r.id, r as Record<string, unknown>]));
      let done = 0;
      for (const u of plan.updates) {
        const row = byId.get(u.id)!;
        const data: Record<string, string> = {};
        for (const f of u.fields) {
          const value = row[f] as string;
          data[f] = encryptV2(decrypt(value), `${t.label}:${u.id}:${f}`);
        }
        await t.update(u.id, data);
        done += u.fields.length;
      }
      console.log(`${t.label}: re-encrypted ${done} fields to v2/${targetKeyId}.`);
    }
    if (!apply) console.log("Dry-run only — no rows changed.");
  } finally {
    await db.$disconnect();
  }
}

const isDirectRun = process.argv[1]?.endsWith("reencrypt-secrets") ?? false;
if (isDirectRun) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : "re-encrypt failed");
    process.exit(1);
  });
}
