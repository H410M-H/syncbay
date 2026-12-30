/**
 * Regression: runner status polling fetch failed mid-build (emochipk redeploy
 * cmy9708dp FAILED after 10 min no heartbeat).
 *
 * 1. checkStatus surfaces the undici cause code instead of bare "fetch failed".
 * 2. checkStatus asks only for log lines after the caller's offset (?since=),
 *    signing the pathname, and fails fast (2 attempts) — the engine poll
 *    loop, not stacked 15 s retries, is the retry.
 * 3. Engine source: polling errors hand off PENDING after the poll budget
 *    instead of throwing after 10 consecutive errors.
 * 4. Runner source: in-memory job logs are a bounded ring buffer and
 *    handleGetBuild honours the since offset with totalLogs.
 */
import assert from "node:assert";
import fs from "node:fs";
import {
  WebhookRunnerDriver,
  describeFetchError,
  pollBackoffDelay,
  isTerminalPollError,
  boundResponseBody,
  STATUS_POLL_TIMEOUT_MS,
  STATUS_POLL_MAX_ATTEMPTS,
  AuthenticationError,
} from "../src/lib/orchestrator/runner-driver";
import { JobPullConsumer, consumerBackoffDelay, isTerminalConsumerStatus, MAX_REPORT_LOG_LINES } from "../runner/src/job-consumer";
import {
  validateRestoreIngressInput,
  restoreIngressKey,
  isRestoreIngressKey,
  isExactBackupKey,
  validateRestoreIngressHead,
  sha256HexToBase64,
  restoreIngressTtlSecs,
  restoreIngressMaxBytes,
  type RestoreIngressHead,
  type RestoreIngressInput,
  type RestoreIngressUpload,
} from "../src/lib/database/restore";

async function run() {
  // 1. Cause detail
  const err: any = new TypeError("fetch failed");
  err.cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  assert.ok(describeFetchError(err).includes("ECONNRESET"), "cause code surfaced");

  let attempts = 0;
  const failing = new WebhookRunnerDriver({
    runnerUrl: "https://runner.syncbay.app",
    webhookSecret: "test-secret",
    retryBaseDelayMs: 1,
    fetchFn: (async () => { attempts++; throw err; }) as any,
  });
  await assert.rejects(failing.checkStatus("job1", { sinceLogCount: 42 }), /ECONNRESET/);
  assert.strictEqual(attempts, 2, "status check makes at most 2 attempts");

  // 2. Since offset + pathname signing
  let seenUrl = "";
  const ok = new WebhookRunnerDriver({
    runnerUrl: "https://runner.syncbay.app",
    webhookSecret: "test-secret",
    fetchFn: (async (url: string) => {
      seenUrl = url;
      return { ok: true, status: 200, json: async () => ({ status: "BUILDING", logs: ["new"], totalLogs: 43 }), text: async () => "" } as any;
    }) as any,
  });
  const check = await ok.checkStatus("job1", { sinceLogCount: 42 });
  assert.ok(seenUrl.endsWith("/api/builds/job1?since=42"), `since offset sent, got ${seenUrl}`);
  assert.strictEqual(check.metadata?.totalLogs, 43);
  assert.deepStrictEqual(check.logs, ["new"]);

  // 3/4. Source guards
  const engine = fs.readFileSync("src/lib/orchestrator/engine.ts", "utf8");
  assert.ok(!engine.includes("10 consecutive attempts"), "engine must not fail deployment on polling errors");
  assert.ok(engine.includes("sinceLogCount: lastLogCount"), "engine polls with log offset");
  const runner = fs.readFileSync("runner/src/index.ts", "utf8");
  assert.ok(runner.includes("MAX_JOB_LOG_LINES"), "runner log ring buffer cap");
  assert.ok(runner.includes("totalLogs:"), "runner reports totalLogs");
  assert.ok(runner.includes('url.searchParams.get("since")'), "runner honours since offset");

  // 5. B: heartbeat timeout alignment + backoff/jitter + terminal fast-fail
  assert.ok(STATUS_POLL_MAX_ATTEMPTS * STATUS_POLL_TIMEOUT_MS < 15_000, "one poll fits inside the 15s lease-renew cadence");
  assert.strictEqual(pollBackoffDelay(1, () => 0), 500);
  assert.strictEqual(pollBackoffDelay(1, () => 1), 1000);
  assert.strictEqual(pollBackoffDelay(3, () => 1), 4000);
  assert.ok(pollBackoffDelay(99, () => 1) <= 15_000, "poll backoff capped");
  assert.ok(isTerminalPollError(new AuthenticationError("nope")));
  assert.ok(isTerminalPollError(new Error("Failed to check build status (HTTP 404): Job x not found")));
  assert.ok(!isTerminalPollError(new Error("Failed to check build status (HTTP 530): tunnel")));
  assert.ok(!isTerminalPollError(new Error("fetch failed (ECONNRESET)")));
  assert.ok(engine.includes("lastPollOkAt"), "engine tracks lastPollOkAt");
  assert.ok(engine.includes("pollBackoffDelay(consecutivePollErrors)"), "engine backs off with jitter");
  assert.ok(engine.includes("isTerminalPollError(pollErr)"), "engine fast-fails terminal polls");
  assert.ok(engine.includes("take: 2000"), "resume dedupe is bounded");
  assert.ok(engine.includes("totalLogs < lastLogCount"), "resume offset realigns when runner total goes backwards");

  // 6. Body timeout: headers arrive, body stalls -> bounded by the deadline.
  const controller = new AbortController();
  const stalled = boundResponseBody(
    { ok: true, status: 200, json: () => new Promise(() => undefined), text: () => new Promise(() => undefined) } as any,
    controller,
    Date.now() + 30
  );
  await assert.rejects((stalled as any).json(), /body timed out/);
  assert.ok(controller.signal.aborted, "deadline aborts the underlying request");

  // 7. Pull consumer: backoff/jitter, terminal statuses, lastPollOkAt, bounded reports.
  assert.ok(consumerBackoffDelay(99, 1000, 15_000, () => 1) <= 15_000);
  assert.ok(isTerminalConsumerStatus(401) && isTerminalConsumerStatus(403));
  assert.ok(!isTerminalConsumerStatus(503) && !isTerminalConsumerStatus(409));
  assert.ok(MAX_REPORT_LOG_LINES > 0 && MAX_REPORT_LOG_LINES <= 1000);
  const consumer = new JobPullConsumer({
    apiUrl: "https://syncbay.example",
    secret: "test-secret",
    daemon: { startJob: () => { throw new Error("unused"); }, stopInstance: async () => ({ stopped: true }), restartInstance: async () => ({ restarted: true, containerId: "c" }) },
    fetchFn: (async () => ({ ok: true, status: 204, json: async () => ({}), text: async () => "" })) as any,
  });
  assert.strictEqual(consumer.lastPollOkAt, 0);
  assert.strictEqual(await consumer.tick(), false, "204 claim = no work");
  assert.ok(consumer.lastPollOkAt > 0, "lastPollOkAt advances on a successful claim poll");
  assert.strictEqual(consumer.terminalError, null);
  const consumerSrc = fs.readFileSync("runner/src/job-consumer.ts", "utf8");
  assert.ok(consumerSrc.includes("dedupeKey"), "log chunk reports carry a bounded dedupe key");
  assert.ok(consumerSrc.includes("sent > state.logs.length"), "consumer resume offset realigns past ring-buffer trim");
  assert.ok(!consumerSrc.includes("AbortSignal.timeout(15000)"), "consumer timeout aligned below heartbeat, not equal to it");

  // 8. Listing prefix + restore ingress (pure validation + source guards).
  const dataRouter = fs.readFileSync("src/server/routers/data.ts", "utf8");
  assert.ok(dataRouter.includes("Prefix: `backups/${databaseId}/`"), "listBackups lists backups/<databaseId>/");
  assert.ok(!dataRouter.includes("Prefix: `backups/$" + "{input.serviceId}/`"), "listBackups no longer lists backups/<serviceId>/");
  assert.ok(dataRouter.includes("createRestoreUpload"), "restore ingress mutation exists");
  assert.ok(dataRouter.includes("deleteRestoreIngressObject"), "ingress dump deleted after successful restore");
  assert.ok(dataRouter.includes('role: { in: ["OWNER", "ADMIN"] }'), "ingress/restore are OWNER/ADMIN only");

  const hex = "a".repeat(64);
  const input: RestoreIngressInput = validateRestoreIngressInput({ sizeBytes: 123, checksumSha256: hex.toUpperCase() }, 1000);
  assert.deepStrictEqual(input, { sizeBytes: 123, checksumSha256: hex });
  assert.throws(() => validateRestoreIngressInput({ sizeBytes: 0, checksumSha256: hex }, 1000), /positive/);
  assert.throws(() => validateRestoreIngressInput({ sizeBytes: 1001, checksumSha256: hex }, 1000), /too large/);
  assert.throws(() => validateRestoreIngressInput({ sizeBytes: 1, checksumSha256: "xyz" }, 1000), /64/);
  assert.ok(restoreIngressTtlSecs({} as any) <= 900 && restoreIngressMaxBytes({} as any) > 0);
  const key = restoreIngressKey("db123", 1700000000000, "b".repeat(32));
  assert.strictEqual(key, `backups/db123/restore-ingress-1700000000000-${"b".repeat(32)}.sql.gz`);
  assert.ok(isRestoreIngressKey(key, "db123"));
  assert.ok(!isRestoreIngressKey(key, "otherdb"), "ingress key is exact to its database");
  assert.ok(!isRestoreIngressKey("backups/db123/123.sql.gz", "db123"), "regular backup is not an ingress key");
  assert.ok(isExactBackupKey("backups/db123/123.sql.gz", "db123"));
  assert.ok(!isExactBackupKey("backups/db123/../other/123.sql.gz", "db123"));
  assert.ok(!isExactBackupKey("backups/other/123.sql.gz", "db123"));
  assert.ok(!isExactBackupKey("backups/db123/nested/123.sql.gz", "db123"));

  const head: RestoreIngressHead = {
    ContentLength: 123,
    ContentType: "application/gzip",
    ChecksumSHA256: sha256HexToBase64(hex),
    Metadata: { sha256: hex, "restore-ingress": "1" },
  };
  assert.ok(validateRestoreIngressHead(head, { sizeBytes: 123, checksumSha256: hex }, 1000).ok);
  assert.ok(!validateRestoreIngressHead({ ...head, ContentLength: 124 }, { sizeBytes: 123 }, 1000).ok, "size mismatch rejected");
  assert.ok(!validateRestoreIngressHead({ ...head, ChecksumSHA256: sha256HexToBase64("c".repeat(64)) }, {}, 1000).ok, "checksum mismatch rejected");
  assert.ok(!validateRestoreIngressHead({ ...head, ChecksumSHA256: undefined }, {}, 1000).ok, "missing checksum fails closed");
  assert.ok(!validateRestoreIngressHead({ ...head, Metadata: { sha256: hex } }, {}, 1000).ok, "non-ingress object rejected");
  const uploadShape: Pick<RestoreIngressUpload, "method"> = { method: "PUT" };
  assert.strictEqual(uploadShape.method, "PUT");

  console.log("✔ runner status polling regression suite passed");
}
run().catch((e) => { console.error(e); process.exit(1); });
