/**
 * One-time migration: encrypt all plaintext EnvironmentVariable.value rows.
 * Run after VAR_ENCRYPTION_KEY is set:
 *   VAR_ENCRYPTION_KEY=<64-hex> npx tsx scripts/encrypt-existing-vars.ts
 *
 * Idempotent — already-encrypted rows (prefix "v1:") are skipped.
 */

import { PrismaClient } from "@prisma/client";
import { encrypt, isEncrypted } from "../src/lib/crypto/env-encryption";

const db = new PrismaClient();

async function main() {
  const vars = await db.environmentVariable.findMany({ select: { id: true, value: true } });
  let encrypted = 0;
  let skipped = 0;
  for (const v of vars) {
    if (isEncrypted(v.value)) { skipped++; continue; }
    await db.environmentVariable.update({ where: { id: v.id }, data: { value: encrypt(v.value) } });
    encrypted++;
  }
  console.log(`Done: ${encrypted} encrypted, ${skipped} already encrypted.`);
  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
