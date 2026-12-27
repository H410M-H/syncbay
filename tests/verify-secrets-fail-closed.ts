/**
 * F-05: secrets encryption fails closed in production; plaintext write
 * paths encrypt; connection URLs encrypted at rest with decrypt-on-read.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decrypt, encrypt, isEncrypted, maybeDecrypt } from "../src/lib/crypto/env-encryption";

const KEY = "a".repeat(64);
const saved = { ...process.env };
try {
  // Production + missing key: encrypt throws, no plaintext fallback.
  process.env.NODE_ENV = "production";
  delete process.env.VAR_ENCRYPTION_KEY;
  assert.throws(() => encrypt("secret"), /VAR_ENCRYPTION_KEY is missing or malformed/);
  // Production + malformed key (right length, not hex): throws.
  process.env.VAR_ENCRYPTION_KEY = "z".repeat(64);
  assert.throws(() => encrypt("secret"), /missing or malformed/);
  process.env.VAR_ENCRYPTION_KEY = "abcd";
  assert.throws(() => encrypt("secret"), /missing or malformed/);

  // Production + valid key: roundtrip, ciphertext format, legacy passthrough.
  process.env.VAR_ENCRYPTION_KEY = KEY;
  const ct = encrypt("postgres://u:p@host/db");
  assert.ok(isEncrypted(ct) && !ct.includes("postgres://"));
  assert.equal(decrypt(ct), "postgres://u:p@host/db");
  assert.equal(maybeDecrypt("postgres://legacy"), "postgres://legacy");

  // Production decrypt with wrong key throws instead of injecting ciphertext.
  process.env.VAR_ENCRYPTION_KEY = "b".repeat(64);
  assert.throws(() => decrypt(ct), /Failed to decrypt/);
  delete process.env.VAR_ENCRYPTION_KEY;
  assert.throws(() => decrypt(ct), /cannot decrypt/);

  // Dev without key: plaintext passthrough preserved for local development.
  process.env.NODE_ENV = "development";
  assert.equal(encrypt("dev-secret"), "dev-secret");
} finally {
  process.env = saved;
}

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
assert.ok(read("src/lib/devops/env-sync.ts").includes("value: encrypt(value)"), "env-sync encrypts");
assert.ok(read("src/lib/templates/provision.ts").includes("value: encrypt(bound.url)"), "template DB binding encrypts");
assert.ok(read("src/lib/database-provider.ts").includes("connectionUrl: encrypt(provisionResult.connectionUrl)"), "connectionUrl encrypted at rest");
assert.ok(read("src/app/api/v1/databases/route.ts").includes("connectionUrl: encrypt(creds.connectionUrl)"), "API DB create encrypts");
for (const [file, needle] of [
  ["src/lib/database-provider.ts", "maybeDecrypt(d.connectionUrl)"],
  ["src/server/routers/query-studio.ts", "maybeDecrypt(dbInstance.connectionUrl)"],
  ["src/server/routers/database.ts", "maybeDecrypt(inst.connectionUrl)"],
  ["src/app/api/v1/databases/[id]/seed/route.ts", "maybeDecrypt(dbRecord.connectionUrl)"],
] as const) {
  assert.ok(read(file).includes(needle), `${file} decrypts on read`);
}

console.log("verify-secrets-fail-closed: all assertions passed");
