/**
 * J5 Slice 2: OAuth/PAT token encryption.
 * Safety-critical: ciphertext never reaches the GitHub token check whose
 * 401 path deletes the stored token; decrypt failure is not "revoked".
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  decryptNullableToken,
  encryptAccountTokenFields,
  encryptNullableToken,
  evaluateStoredToken,
  prepareAccountForLink,
} from "../src/lib/crypto/account-tokens";
import { encrypt, isEncrypted } from "../src/lib/crypto/env-encryption";
import { planAccountTokenBackfill } from "../scripts/encrypt-existing-vars";

process.env.VAR_ENCRYPTION_KEY = "b".repeat(64);

// Encrypt fields null-safely, idempotent on already-encrypted.
const enc = encryptAccountTokenFields({
  access_token: "gho_plain",
  refresh_token: null,
  id_token: undefined,
  provider: "github",
});
assert.ok(enc.access_token && isEncrypted(enc.access_token));
assert.equal(enc.refresh_token, null);
assert.equal(enc.id_token, undefined);
assert.equal(decryptNullableToken(enc.access_token), "gho_plain");
assert.equal(encryptNullableToken(enc.access_token), enc.access_token);
assert.equal(encryptNullableToken(null), null);

// Legacy plaintext dual-read.
assert.equal(decryptNullableToken("gho_legacy"), "gho_legacy");

// Decrypt-before-check: check receives plaintext, never ciphertext.
let seenByCheck: string | null = null;
const ok = await evaluateStoredToken(encrypt("gho_secret"), async (t) => {
  seenByCheck = t;
  return "valid";
});
assert.equal(seenByCheck, "gho_secret");
assert.deepEqual(ok, { state: "valid", token: "gho_secret" });

// Revoked only on real 401 for the decrypted token.
const revoked = await evaluateStoredToken(encrypt("gho_dead"), async () => "revoked");
assert.deepEqual(revoked, { state: "revoked", token: null });

// Decrypt failure: check never called, state is not revoked (no deletion).
process.env.NODE_ENV = "production";
let checkCalled = false;
const corrupt = "v1:" + "00".repeat(12) + ":" + "00".repeat(16) + ":" + "00".repeat(8);
const failed = await evaluateStoredToken(corrupt, async () => {
  checkCalled = true;
  return "revoked";
});
assert.equal(checkCalled, false);
assert.equal(failed.state, "decrypt-failed");
process.env.NODE_ENV = "test";

// Backfill plan: counts only, idempotent.
const rows = [
  { id: "1", access_token: "gho_a", refresh_token: "r1", id_token: "i1" },
  { id: "2", access_token: encrypt("gho_b"), refresh_token: null, id_token: null },
];
const plan = planAccountTokenBackfill(rows);
assert.equal(plan.access_token.plaintext, 1);
assert.equal(plan.refresh_token.plaintext, 1);
assert.deepEqual(plan.updates, [{ id: "1", fields: ["access_token", "refresh_token", "id_token"] }]);
assert.ok(!JSON.stringify(plan).includes("gho_a"));

// Source guards: all write paths encrypt, readers decrypt.
const auth = readFileSync("src/lib/auth.ts", "utf8");
assert.ok(auth.includes("linkAccount") && auth.includes("prepareAccountForLink(account"));
assert.ok(!auth.includes("access_token: account.access_token"));
assert.ok(!auth.includes("refresh_token: account.refresh_token"));
// Refresh token preserved when provider omits it on re-sign-in.
assert.ok(auth.includes("account.refresh_token") && auth.includes("? { refresh_token:"));
const gh = readFileSync("src/lib/github.ts", "utf8");
assert.ok(gh.includes("evaluateStoredToken(account.access_token, check)"));
assert.ok(!gh.includes("check(account.access_token)"));
const router = readFileSync("src/server/routers/github.ts", "utf8");
assert.ok(router.includes("encryptNullableToken(cleanToken)"));
assert.ok(!router.includes("access_token: cleanToken"));
assert.ok(!router.includes("Bearer ${account.access_token}"));

// Callback resilience: encryption failure (production, malformed key) must
// null token fields, never throw, never keep plaintext.
process.env.NODE_ENV = "production";
process.env.VAR_ENCRYPTION_KEY = "not-hex";
let reported: unknown = null;
const linked = prepareAccountForLink(
  { access_token: "gho_plain", refresh_token: "r", id_token: undefined, provider: "github" },
  (e) => { reported = e; }
);
assert.equal(linked.access_token, null);
assert.equal(linked.refresh_token, null);
assert.equal(linked.id_token, undefined);
assert.ok(reported instanceof Error);
process.env.NODE_ENV = "test";
process.env.VAR_ENCRYPTION_KEY = "b".repeat(64);
const linkedOk = prepareAccountForLink({ access_token: "gho_plain", provider: "github" });
assert.ok(linkedOk.access_token && isEncrypted(linkedOk.access_token));

console.log("verify-oauth-token-encryption: all assertions passed");
