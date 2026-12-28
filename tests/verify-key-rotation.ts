/**
 * Slice 3 key-rotation tests: v2 format, AAD, dual-read, fail-closed
 * unknown keyId, write gate, re-encrypt plan idempotency.
 * Run: npm run test:key-rotation
 */
import assert from "node:assert/strict";

process.env.NODE_ENV = "production";
process.env.VAR_ENCRYPTION_KEY = "11".repeat(32);
process.env.VAR_ENCRYPTION_KEY_NEXT = "22".repeat(32);
process.env.VAR_ENCRYPTION_KEY_ID = "k2";
delete process.env.VAR_ENCRYPTION_WRITE_V2;

const {
  encrypt,
  encryptV2,
  decrypt,
  maybeDecrypt,
  isEncrypted,
  encryptionVersion,
  storedKeyId,
} = await import("../src/lib/crypto/env-encryption");
const { planReencrypt, classifyRotation } = await import("../scripts/reencrypt-secrets");

// v1 still the write format, round-trips.
const v1 = encrypt("secret-value");
assert.ok(v1.startsWith("v1:"));
assert.equal(encryptionVersion(v1), "v1");
assert.equal(storedKeyId(v1), "k1");
assert.equal(decrypt(v1), "secret-value");
assert.equal(maybeDecrypt("legacy-plaintext"), "legacy-plaintext");

// Hard gate: v2 writes refuse while WRITE_V2 is unset.
assert.throws(() => encryptV2("x", "Account:1:access_token"), /gated off/);

// Enable gate in-test only: v2 round-trip + AAD assertion.
process.env.VAR_ENCRYPTION_WRITE_V2 = "true";
const v2 = encryptV2("token-value", "Account:row1:access_token");
assert.ok(v2.startsWith("v2:k2:"));
assert.ok(isEncrypted(v2));
assert.equal(encryptionVersion(v2), "v2");
assert.equal(storedKeyId(v2), "k2");
assert.equal(decrypt(v2), "token-value");
assert.equal(decrypt(v2, "Account:row1:access_token"), "token-value");
// AAD mismatch fails closed.
assert.throws(() => decrypt(v2, "Account:row2:access_token"), /AAD/);
// Tampered ciphertext fails closed.
const tampered = v2.slice(0, -2) + (v2.endsWith("00") ? "ff" : "00");
assert.throws(() => decrypt(tampered), /Failed to decrypt/);
// Unknown keyId fails closed in production.
const unknown = v2.replace("v2:k2:", "v2:k9:");
assert.throws(() => decrypt(unknown), /No key configured/);
delete process.env.VAR_ENCRYPTION_WRITE_V2;

// Re-encrypt plan: counts + idempotency, ids/fields only.
const rows = [
  { id: "a", value: v1 },
  { id: "b", value: v2 },
  { id: "c", value: "plain" },
  { id: "d", value: "" },
];
const plan = planReencrypt(rows, ["value"], "k2");
assert.equal(plan.counts.value.v1, 1);
assert.equal(plan.counts.value.v2Target, 1);
assert.equal(plan.counts.value.plaintext, 1);
assert.equal(plan.counts.value.empty, 1);
assert.deepEqual(plan.updates.map((u) => u.id).sort(), ["a", "c"]);
assert.ok(!JSON.stringify(plan).includes("secret-value"));
assert.equal(classifyRotation(v2, "k2"), "v2Target");
assert.equal(classifyRotation(v2, "k3"), "v2Other");
const done = planReencrypt([{ id: "b", value: v2 }], ["value"], "k2");
assert.equal(done.updates.length, 0);

console.log("verify-key-rotation: all assertions passed");
