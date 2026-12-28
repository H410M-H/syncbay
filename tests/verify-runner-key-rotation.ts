/**
 * Verification: staged runner HMAC key rotation dual-accept.
 * Current, RUNNER_SECRET_NEXT and RUNNER_SECRET_PREVIOUS all verify
 * (HMAC request auth, bearer runner auth, cron auth); unknown secrets and
 * replays are rejected; fingerprints never equal/contain the secret.
 * Pure: no database, no network.
 */
import assert from "node:assert";
import { signRequest } from "../src/lib/orchestrator/runner-driver";
import { verifyRunnerRequest } from "../src/lib/orchestrator/runner-request-auth";
import { readRunnerSecrets } from "../src/lib/orchestrator/runner-secret";
import { generateRunnerKey, runnerKeyFingerprint } from "../src/lib/orchestrator/runner-key-fingerprint";
import { hasValidRunnerSecret } from "../src/lib/edge/runner-auth";
import { isAuthorizedCronRequest } from "../src/lib/crons/cron-auth";

for (const k of ["RUNNER_WEBHOOK_SECRET", "SYNCBAY_WEBHOOK_SECRET", "CRON_SECRET"]) delete process.env[k];
process.env.RUNNER_SECRET = "rotation-current-secret";
process.env.RUNNER_SECRET_NEXT = "rotation-next-secret";
process.env.RUNNER_SECRET_PREVIOUS = "rotation-previous-secret";

let passed = 0;
function step(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✔ ${name}`);
}

step("slots: current, next, previous in order, deduped", () => {
  assert.deepStrictEqual(readRunnerSecrets().map((e) => e.slot), ["current", "next", "previous"]);
});

step("HMAC request auth accepts all three slots, rejects unknown + replay", () => {
  for (const secret of ["rotation-current-secret", "rotation-next-secret", "rotation-previous-secret"]) {
    const { headers } = signRequest(secret, "POST", "/api/v1/runner/jobs/claim", "{}");
    assert.strictEqual(verifyRunnerRequest(new Headers(headers), "POST", "/api/v1/runner/jobs/claim", "{}"), true, secret);
    assert.strictEqual(verifyRunnerRequest(new Headers(headers), "POST", "/api/v1/runner/jobs/claim", "{}"), false, "replay");
  }
  const { headers } = signRequest("unknown-secret", "POST", "/api/v1/runner/jobs/claim", "{}");
  assert.strictEqual(verifyRunnerRequest(new Headers(headers), "POST", "/api/v1/runner/jobs/claim", "{}"), false);
});

step("bearer runner auth + cron auth accept next/previous, reject unknown", () => {
  for (const secret of ["rotation-current-secret", "rotation-next-secret", "rotation-previous-secret"]) {
    assert.strictEqual(hasValidRunnerSecret(new Headers({ authorization: `Bearer ${secret}` })), true);
    assert.strictEqual(isAuthorizedCronRequest(new Headers({ authorization: `Bearer ${secret}` })), true);
  }
  assert.strictEqual(hasValidRunnerSecret(new Headers({ authorization: "Bearer nope" })), false);
  assert.strictEqual(isAuthorizedCronRequest(new Headers({ authorization: "Bearer nope" })), false);
});

step("generated keys are sbr_ak_ prefixed, unique, fingerprint is safe", () => {
  const a = generateRunnerKey();
  const b = generateRunnerKey();
  assert.match(a, /^sbr_ak_[A-Za-z0-9_-]{40,}$/);
  assert.notStrictEqual(a, b);
  const fp = runnerKeyFingerprint(a);
  assert.match(fp, /^[a-f0-9]{16}$/);
  assert.ok(!a.includes(fp));
  assert.strictEqual(fp, runnerKeyFingerprint(a));
  assert.notStrictEqual(fp, runnerKeyFingerprint(b));
});

console.log(`\n${passed} runner key rotation checks passed`);
