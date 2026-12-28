/**
 * Dual-accept runner secret rotation: current signs/sends, next/previous are
 * verify-only (HMAC, bearer/x-runner-secret, proxy-auth), POST
 * /api/auth/verify-key reports slot+fingerprint, and child environments never
 * carry a runner secret.
 */

import assert from "node:assert";
import * as crypto from "node:crypto";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, MockPipelineExecutor, hostEnvForApps } from "../src/pipeline.ts";
import { RunnerDaemon } from "../src/index.ts";
import { RunnerServices } from "../src/services.ts";
import { containerEnv } from "../src/launch.ts";
import { NonceCache, verifyAndConsumeAny, verifyCanonicalSignatureAny } from "../src/request-auth.ts";
import { signProxyAuth, verifyProxyAuthAny } from "../src/proxy-auth.ts";
import {
  resolveRunnerSecrets,
  secretFingerprint,
  stripRunnerSecretEnv,
  verifyRunnerSecretHeaders,
} from "../src/runner-secrets.ts";

const CURRENT = "current-test-secret";
const NEXT = "next-test-secret";
const PREVIOUS = "previous-test-secret";
const ENTRIES = resolveRunnerSecrets({ current: CURRENT, next: NEXT, previous: PREVIOUS, env: {} });

function signedParts(secret: string, body = "{}") {
  const timestamp = Date.now().toString();
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${nonce}.POST./api/auth/verify-key.${body}`)
    .digest("hex");
  return { method: "POST", pathname: "/api/auth/verify-key", body, signature: `sha256=${signature}`, timestamp, nonce };
}

test("resolveRunnerSecrets: alias precedence, empty slots dropped, duplicates keep earlier slot", () => {
  assert.deepStrictEqual(
    resolveRunnerSecrets({
      env: {
        RUNNER_WEBHOOK_SECRET: "a",
        RUNNER_SECRET: "b",
        SYNCBAY_WEBHOOK_SECRET: "c",
        RUNNER_SECRET_NEXT: "n",
        RUNNER_SECRET_PREVIOUS: "p",
      },
    }).map((e) => [e.slot, e.secret]),
    [
      ["current", "a"],
      ["next", "n"],
      ["previous", "p"],
    ],
    "only the first current alias is current"
  );
  assert.deepStrictEqual(
    resolveRunnerSecrets({ env: { SYNCBAY_WEBHOOK_SECRET: "c" } }).map((e) => e.slot),
    ["current"]
  );
  assert.deepStrictEqual(
    resolveRunnerSecrets({ current: "same", next: "same", previous: "same", env: {} }).map((e) => e.slot),
    ["current"],
    "promoted secret reports as current"
  );
  assert.deepStrictEqual(resolveRunnerSecrets({ current: CURRENT, next: "", env: { RUNNER_SECRET_NEXT: NEXT } }), [
    { slot: "current", secret: CURRENT },
  ]);
});

test("fingerprint is sha256 hex prefix, never the secret", () => {
  const expected = crypto.createHash("sha256").update(NEXT).digest("hex").slice(0, 16);
  assert.strictEqual(secretFingerprint(NEXT), expected);
  assert.match(secretFingerprint(NEXT), /^[a-f0-9]{16}$/);
  assert.ok(!secretFingerprint(NEXT).includes(NEXT));
});

test("HMAC dual-accept: current/next/previous verify, nonce single-use across slots", () => {
  for (const [secret, slot] of [
    [CURRENT, "current"],
    [NEXT, "next"],
    [PREVIOUS, "previous"],
  ] as const) {
    assert.strictEqual(verifyCanonicalSignatureAny(ENTRIES, signedParts(secret))?.slot, slot);
  }
  assert.strictEqual(verifyCanonicalSignatureAny(ENTRIES, signedParts("wrong-secret")), null);

  const cache = new NonceCache();
  const parts = signedParts(NEXT);
  assert.strictEqual(verifyAndConsumeAny(ENTRIES, cache, parts)?.slot, "next");
  assert.strictEqual(verifyAndConsumeAny(ENTRIES, cache, parts), null, "replay rejected");
  // Same nonce re-signed under another slot is still a replay.
  const resigned = { ...parts, signature: signedParts(CURRENT).signature };
  const ts = parts.timestamp;
  const sig = crypto.createHmac("sha256", CURRENT).update(`${ts}.${parts.nonce}.POST./api/auth/verify-key.${parts.body}`).digest("hex");
  resigned.signature = `sha256=${sig}`;
  assert.strictEqual(verifyAndConsumeAny(ENTRIES, cache, resigned), null);
});

test("bearer / x-runner-secret dual-accept", () => {
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { authorization: `Bearer ${NEXT}` })?.slot, "next");
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { authorization: `bearer ${PREVIOUS}` })?.slot, "previous");
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { xRunnerSecret: CURRENT })?.slot, "current");
  assert.strictEqual(
    verifyRunnerSecretHeaders(ENTRIES, { authorization: `Bearer ${NEXT}`, xRunnerSecret: NEXT })?.slot,
    "next"
  );
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { authorization: `Bearer ${NEXT}`, xRunnerSecret: CURRENT }), null);
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { authorization: NEXT }), null, "bare authorization is not bearer");
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, { xRunnerSecret: "wrong-secret" }), null);
  assert.strictEqual(verifyRunnerSecretHeaders(ENTRIES, {}), null);
});

test("proxy-auth dual-accept; signing stays the given (current) secret", () => {
  for (const [secret, slot] of [
    [CURRENT, "current"],
    [NEXT, "next"],
    [PREVIOUS, "previous"],
  ] as const) {
    assert.strictEqual(verifyProxyAuthAny(ENTRIES, 12345, signProxyAuth(secret, 12345))?.slot, slot);
  }
  assert.strictEqual(verifyProxyAuthAny(ENTRIES, 12345, signProxyAuth("wrong-secret", 12345)), null);
  assert.strictEqual(verifyProxyAuthAny(ENTRIES, 12346, signProxyAuth(NEXT, 12345)), null, "still bound to the port");
});

test("runner secrets stripped from child/container env", () => {
  const dirty = {
    RUNNER_WEBHOOK_SECRET: CURRENT,
    RUNNER_SECRET: CURRENT,
    SYNCBAY_WEBHOOK_SECRET: CURRENT,
    RUNNER_SECRET_NEXT: NEXT,
    RUNNER_SECRET_PREVIOUS: PREVIOUS,
    runner_secret_next: NEXT,
    KEEP_ME: "yes",
  };
  assert.deepStrictEqual(stripRunnerSecretEnv(dirty), { KEEP_ME: "yes" });

  const contained = containerEnv(dirty);
  assert.deepStrictEqual(contained.env, { KEEP_ME: "yes" });
  assert.deepStrictEqual(contained.dockerFlags, ["-e KEEP_ME"]);
  assert.ok(contained.skipped.includes("RUNNER_SECRET_NEXT"));

  const saved = { ...process.env };
  try {
    Object.assign(process.env, dirty);
    const host = hostEnvForApps();
    for (const name of Object.keys(dirty)) {
      if (name !== "KEEP_ME") assert.strictEqual(host[name], undefined, name);
    }
  } finally {
    for (const name of Object.keys(dirty)) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test("POST /api/auth/verify-key: slot+fingerprint per secret, 401 otherwise, replay rejected", async () => {
  const pm = new PortManager({ rangeStart: 36600, rangeEnd: 36650 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: CURRENT,
    webhookSecretNext: NEXT,
    webhookSecretPrevious: PREVIOUS,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    services: new RunnerServices({ portManager: pm, mode: "mock", dbHost: "127.0.0.1" }),
  });
  const base = `http://127.0.0.1:${await daemon.start()}`;
  const post = (parts: ReturnType<typeof signedParts>) =>
    fetch(`${base}/api/auth/verify-key`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Syncbay-Signature": parts.signature,
        "X-Syncbay-Timestamp": parts.timestamp,
        "X-Syncbay-Nonce": parts.nonce,
      },
      body: parts.body,
    });
  try {
    assert.strictEqual(daemon.webhookSecret, CURRENT, "outbound/signing secret stays current");
    for (const [secret, slot] of [
      [CURRENT, "current"],
      [NEXT, "next"],
      [PREVIOUS, "previous"],
    ] as const) {
      const res = await post(signedParts(secret));
      assert.strictEqual(res.status, 200, slot);
      const json = await res.json();
      assert.deepStrictEqual(json, { ok: true, slot, fingerprint: secretFingerprint(secret) });
      assert.ok(!JSON.stringify(json).includes(secret), "secret never returned");
    }
    const wrong = await post(signedParts("wrong-secret"));
    assert.strictEqual(wrong.status, 401);
    assert.strictEqual((await wrong.json()).ok, false);

    const unsigned = await fetch(`${base}/api/auth/verify-key`, { method: "POST", body: "{}" });
    assert.strictEqual(unsigned.status, 401);
    await unsigned.arrayBuffer();

    const parts = signedParts(NEXT);
    assert.strictEqual((await post(parts)).status, 200);
    const replay = await post(parts);
    assert.strictEqual(replay.status, 401, "nonce is single-use");
    await replay.arrayBuffer();
  } finally {
    await daemon.stop();
  }
});
