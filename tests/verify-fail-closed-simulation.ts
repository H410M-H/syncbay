/**
 * J4 regression tests: production must fail closed instead of simulating.
 * 1. Managed DB provisioning without RUNNER_URL throws in production; mock health unhealthy.
 * 2. Explicit mock/simulated/serverless-local/force-local/fallback env cannot bypass preflight.
 * 3. Terminal route returns 503 in production (source assertion; route needs Next runtime).
 * Existing-data audit (counts of .syncbay-db.internal records / simulated deployments)
 * is an operator/dashboard step against production data — not runnable from the repo.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { getRunnerConfigStatus, runnerFallbackLocalEnabled } from "../src/lib/orchestrator/runner-config";
import { checkDatabaseHealth, provisionManagedDatabase } from "../src/lib/database-provider";

const KEYS = ["NODE_ENV","RUNNER_URL","RUNNER_DRIVER","RUNNER_FORCE_LOCAL","RUNNER_FORCE_REMOTE","RUNNER_FALLBACK_LOCAL","RUNNER_FALLBACK","VERCEL","AWS_LAMBDA_FUNCTION_NAME","RUNNER_SECRET","DATABASE_PARTNER_API_KEY"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
function setEnv(env: Record<string, string | undefined>) {
  for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
}
async function main() {
  // 1. DB provisioning fail-closed in production
  setEnv({ NODE_ENV: "production" });
  await assert.rejects(
    () => provisionManagedDatabase({ name: "x", provider: "POSTGRES" }),
    /simulated databases are disabled in production/,
    "production DB provisioning without runner must throw"
  );
  const health = await checkDatabaseHealth({ id: "sb-db-postgres-x", partnerDbId: "sb-db-postgres-x", containerId: null });
  assert.strictEqual(health.healthy, false, "mock DB must not be healthy in production");
  assert.strictEqual(health.status, "UNHEALTHY");
  // dev mock still works
  setEnv({ NODE_ENV: "development" });
  const mock = await provisionManagedDatabase({ name: "x", provider: "POSTGRES" });
  assert.strictEqual(mock.mode, "mock");
  console.log("✔ DB provisioning/health fail closed in production, mock preserved in dev");

  // 2. Driver/fallback bans
  for (const env of [
    { NODE_ENV: "production", RUNNER_DRIVER: "mock" },
    { NODE_ENV: "production", RUNNER_DRIVER: "simulated" },
    { NODE_ENV: "production", VERCEL: "1", RUNNER_DRIVER: "local" },
    { NODE_ENV: "production", RUNNER_FORCE_LOCAL: "true", RUNNER_URL: "https://runner.example.com", RUNNER_SECRET: "s" },
    { NODE_ENV: "production", RUNNER_DRIVER: "webhook", RUNNER_URL: "https://runner.example.com", RUNNER_SECRET: "s", RUNNER_FALLBACK_LOCAL: "true" },
    { NODE_ENV: "production", RUNNER_DRIVER: "webhook", RUNNER_URL: "https://runner.example.com", RUNNER_SECRET: "s", RUNNER_FALLBACK: "local" },
  ]) {
    setEnv(env);
    const status = getRunnerConfigStatus();
    assert.ok(status.problem, `expected problem for ${JSON.stringify(env)}, got ${JSON.stringify(status)}`);
  }
  assert.strictEqual(runnerFallbackLocalEnabled({ NODE_ENV: "production", RUNNER_FALLBACK_LOCAL: "true" } as any), false);
  assert.strictEqual(runnerFallbackLocalEnabled({ NODE_ENV: "production", RUNNER_FALLBACK: "local" } as any), false);
  assert.strictEqual(runnerFallbackLocalEnabled({ NODE_ENV: "development", RUNNER_FALLBACK_LOCAL: "true" } as any), true);
  // healthy production config has no problem
  setEnv({ NODE_ENV: "production", RUNNER_DRIVER: "webhook", RUNNER_URL: "https://runner.example.com", RUNNER_SECRET: "s", RUNNER_FALLBACK_LOCAL: "false" });
  assert.strictEqual(getRunnerConfigStatus().problem, undefined);
  console.log("✔ mock/local/force-local/fallback banned in production preflight");

  // 3. Terminal 503 source gate
  const route = readFileSync(new URL("../src/app/api/services/[id]/terminal/route.ts", import.meta.url), "utf8");
  assert.ok(route.includes('process.env.NODE_ENV === "production"'), "terminal checks production");
  assert.ok(route.includes("status: 503"), "terminal returns 503 in production");
  assert.ok(route.indexOf("status: 503") < route.indexOf("using simulated shell"), "503 gate precedes simulated shell");
  console.log("✔ terminal fails closed in production");

  setEnv(saved as any);
  console.log("verify-fail-closed-simulation: all passed");
}
main().catch((e) => { console.error(e); process.exit(1); });
