/**
 * Route 3 runner-mediated DB ops: loopback detection + static safety assertions.
 * No live DB/runner needed.
 */
import assert from "node:assert";
import * as fs from "node:fs";

process.env.RUNNER_URL = process.env.RUNNER_URL || "http://127.0.0.1:9999";

async function main() {
  const { isLoopbackConnectionUrl, shouldUseRunnerQuery } = await import("../src/lib/query-studio/runner");
  assert.equal(isLoopbackConnectionUrl("postgresql://postgres:x@127.0.0.1:54320/main"), true);
  assert.equal(isLoopbackConnectionUrl("postgresql://postgres:x@localhost:5432/main"), true);
  assert.equal(isLoopbackConnectionUrl("postgresql://postgres:x@db.example.com:5432/main"), false);
  assert.equal(isLoopbackConnectionUrl("not a url"), false);
  assert.equal(shouldUseRunnerQuery("POSTGRES", "postgresql://postgres:x@127.0.0.1:54320/main"), true);
  assert.equal(shouldUseRunnerQuery("POSTGRES", "postgresql://postgres:x@db.example.com:5432/main"), false);
  assert.equal(shouldUseRunnerQuery("REDIS", "redis://127.0.0.1:6379"), false);

  const services = fs.readFileSync("runner/src/services.ts", "utf8");
  assert.match(services, /action === "restore"/);
  assert.match(services, /action === "query"/);
  assert.match(services, /ON_ERROR_STOP=1/);
  assert.match(services, /confirmEmpty/);
  assert.match(services, /Target is not empty/);
  assert.match(services, /DOWNLOAD_URL: presignedUrl/); // env, never argv
  assert.match(services, /BEGIN TRANSACTION READ ONLY/);
  assert.match(services, /pg_read_all_data/);
  assert.match(services, /statement_timeout/);
  assert.ok(!services.includes("0.0.0.0:${port}"), "DB port must stay loopback-published");

  const restore = fs.readFileSync("src/lib/database/restore.ts", "utf8");
  assert.match(restore, /GetObjectCommand/);
  assert.match(restore, /R2_BACKUP_BUCKET/);
  assert.match(restore, /confirmEmpty: true/);

  const data = fs.readFileSync("src/server/routers/data.ts", "utf8");
  assert.ok(!data.includes("not_implemented"), "restore skeleton replaced");
  assert.match(data, /OWNER.*ADMIN|ADMIN/);

  console.log("verify-runner-db-ops: all assertions passed");
}
main().catch((e) => { console.error(e); process.exit(1); });
