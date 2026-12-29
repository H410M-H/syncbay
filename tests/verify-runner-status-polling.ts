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
import { WebhookRunnerDriver, describeFetchError } from "../src/lib/orchestrator/runner-driver";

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

  console.log("✔ runner status polling regression suite passed");
}
run().catch((e) => { console.error(e); process.exit(1); });
