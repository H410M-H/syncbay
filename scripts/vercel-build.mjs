#!/usr/bin/env node
/**
 * Vercel build entrypoint (`npm run vercel-build`; Vercel prefers it over `build`).
 *
 * 1. prisma generate
 * 2. production only: prisma migrate deploy, so the schema the code expects exists before the
 *    new deployment goes live. A failure stops the build and the previous deployment keeps serving.
 * 3. next build
 *
 * Preview and development builds never touch the database. Set SKIP_DB_MIGRATE=1 to skip step 2.
 * Connection strings are never printed.
 *
 * Transient database-connection exhaustion (small RDS, many serverless
 * instances) must not strand a production fix undeployed: migrate status /
 * deploy retry with backoff on connection-slot errors, and when status
 * proves the schema is already up to date the deploy step is skipped
 * entirely instead of opening another connection.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

const PRISMA = ["node_modules/prisma/build/index.js"];
const NEXT = ["node_modules/next/dist/bin/next", "build"];

function run(args, { capture = false, env = process.env } = {}) {
  const res = spawnSync(process.execPath, args, {
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (capture) {
    // Prisma output names the database host, never the password; still redact credentials defensively.
    const redact = (s) => (s || "").replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, "$1***@");
    process.stdout.write(redact(res.stdout));
    process.stderr.write(redact(res.stderr));
  }
  return { code: res.status ?? 1, output: `${res.stdout || ""}${res.stderr || ""}` };
}

function step(title) {
  console.log(`\n[vercel-build] ${title}`);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const TRANSIENT_DB =
  /remaining connection slots|too many (database )?connections|connection.*(timed out|timeout|refused|reset)|ECONNRESET|ETIMEDOUT|P1001|P1002|P1008|P1017/i;

/** Retry a captured Prisma step while it fails on transient connection errors. */
function runWithDbRetry(title, args, env) {
  const delaysMs = [5_000, 10_000, 20_000, 30_000, 30_000];
  let result = run(args, { capture: true, env });
  for (let attempt = 0; result.code !== 0 && attempt < delaysMs.length; attempt++) {
    if (!TRANSIENT_DB.test(result.output)) break;
    console.warn(
      `[vercel-build] ${title} hit a transient database connection error; ` +
        `retrying in ${delaysMs[attempt] / 1000}s (attempt ${attempt + 2}/${delaysMs.length + 1}).`
    );
    sleepSync(delaysMs[attempt]);
    result = run(args, { capture: true, env });
  }
  return result;
}

function migrationNames(output) {
  return [...new Set((output.match(/\b\d{14}_[a-z0-9_]+\b/gi) || []).map((m) => m.trim()))];
}

function shouldMigrate() {
  if (process.env.SKIP_DB_MIGRATE === "1") return { ok: false, why: "SKIP_DB_MIGRATE=1" };
  if (process.env.VERCEL_ENV !== "production") return { ok: false, why: `VERCEL_ENV=${process.env.VERCEL_ENV || "unset"} (production only)` };
  // Fail closed: a production deploy without a database URL must not ship
  // code whose schema was never migrated. SKIP_DB_MIGRATE=1 is the explicit
  // opt-out handled above.
  if (!process.env.DATABASE_URL) return { ok: false, fatal: "VERCEL_ENV=production but DATABASE_URL is not set; refusing to build without migrating. Set DATABASE_URL (and DIRECT_URL), or SKIP_DB_MIGRATE=1 to deploy without migrating." };
  return { ok: true };
}

function migrate() {
  const env = { ...process.env };
  if (!env.DIRECT_URL) {
    env.DIRECT_URL = env.DATABASE_URL;
    console.warn("[vercel-build] DIRECT_URL is not set; using DATABASE_URL for migrations.");
  }
  if (/-pooler\.|pgbouncer=true/i.test(env.DIRECT_URL)) {
    console.warn(
      "[vercel-build] The migration URL looks pooled (pgbouncer / -pooler). Prisma migrations need a direct connection: set DIRECT_URL to the non-pooled URL if this step fails."
    );
  }

  step("prisma migrate status");
  const status = runWithDbRetry("prisma migrate status", [...PRISMA, "migrate", "status"], env);

  const pending = /following migrations? have not yet been applied/i.test(status.output)
    ? migrationNames(status.output.split(/have not yet been applied/i)[1] || "")
    : [];
  if (pending.length) console.log(`[vercel-build] Pending migrations: ${pending.join(", ")}`);

  // Schema already current: do not open another connection just to no-op.
  if (status.code === 0 && /database schema is up to date/i.test(status.output)) {
    console.log("[vercel-build] Database schema is up to date; skipping prisma migrate deploy.");
    return;
  }

  step("prisma migrate deploy");
  const deploy = runWithDbRetry("prisma migrate deploy", [...PRISMA, "migrate", "deploy"], env);
  if (deploy.code !== 0) {
    if (/P3005/.test(deploy.output)) {
    // The DB has tables but no migration history: refuse to guess, explain how to baseline.
    console.error(`\n[vercel-build] The production database has tables but no Prisma migration history (P3005).
It was probably created with \`prisma db push\`. Baseline it once from your machine, then redeploy:

  1. DATABASE_URL=<redacted>
       --from-url "$DIRECT_URL" --to-schema-datamodel prisma/schema.prisma --script
     (shows what is missing compared with the current schema)
  2. For every migration in prisma/migrations whose changes already exist in the database:
       DATABASE_URL=<redacted>
  3. DATABASE_URL=<redacted>
     (applies the remaining migrations)

Or set SKIP_DB_MIGRATE=1 to deploy without migrating (the app will fail on missing columns).
`);
      process.exit(1);
    }

    console.error("[vercel-build] prisma migrate deploy failed; stopping the build so the current deployment stays live.");
    process.exit(deploy.code || 1);
  }
}

step("prisma generate");
if (run([...PRISMA, "generate"]).code !== 0) process.exit(1);

const decision = shouldMigrate();
if (decision.fatal) {
  console.error(`\n[vercel-build] ${decision.fatal}`);
  process.exit(1);
}
if (decision.ok) migrate();
else console.log(`\n[vercel-build] Skipping database migrations: ${decision.why}`);

step("clear restored webpack cache");
// Vercel restores .next/cache from a previous deployment. That restored
// cache is poisoned for this app: cache-restored builds fail collecting
// page data for /api/trpc/[trpc] ("(0 , g.patchFetch) is not a function")
// while identical commits succeed with the cache skipped. Delete it so
// every Vercel build compiles clean (next.config.ts also disables the
// webpack filesystem cache in production). node_modules caching, which
// only speeds up install, is untouched.
rmSync(".next/cache", { recursive: true, force: true });

step("next build");
process.exit(run(NEXT).code);
