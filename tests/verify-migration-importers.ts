/**
 * Verification: migration importers (Phase A, A7a) — pure parsers only.
 *
 * Covers .env text, the Docker Compose YAML subset, Railway/Render/Heroku JSON
 * exports (several shapes each), the generic JSON fallback, auto-detection, and
 * the secret-handling contract: values stay in the plan, never appear in
 * warnings/errors, and redactPlanForDisplay produces a log-safe copy.
 *
 * No database, network, or provisioning is involved: importers produce a plan
 * preview only.
 *
 * Usage: npm run test:migration
 */

import assert from "node:assert";
import {
  MIGRATION_MAX_BYTES,
  MigrationImportError,
  parseDockerCompose,
  parseEnvText,
  parseMigrationInput,
  parsePlatformExport,
  redactPlanForDisplay,
  type MigrationDatabase,
  type MigrationEnvVar,
  type MigrationPlan,
  type MigrationService,
  type MigrationSource,
} from "../src/lib/migration/importers";

let passed = 0;
const ok = (msg: string) => {
  passed += 1;
  console.log(`  ✔ ${msg}`);
};

const SECRET_VALUE = "super-secret-value-123";
const envValue = (service: MigrationService, key: string): string | undefined =>
  service.env.find((e: MigrationEnvVar) => e.key === key)?.value;
const dbKinds = (plan: MigrationPlan): MigrationDatabase["kind"][] => plan.databases.map((d) => d.kind);

// ─── .env text ────────────────────────────────────────────────────────────────

console.log("\n[1] .env text");
{
  const plan = parseEnvText(
    [
      "# comment",
      "export DATABASE_URL=postgres://user:pass@host:5432/app",
      'API_KEY="quoted value"',
      "SINGLE='single # not comment'",
      "PLAIN=value # inline comment",
      "EMPTY=",
      "PORT=3000",
      "PORT=4000",
      "not an assignment",
      "1BAD=x",
      `SESSION_SECRET=${SECRET_VALUE}`,
      'MULTI="line one',
      'line two"',
    ].join("\n")
  );
  const source: MigrationSource = plan.source;
  assert.strictEqual(source, "env");
  assert.strictEqual(plan.services.length, 1);
  const app = plan.services[0];
  assert.strictEqual(app.name, "app");
  assert.deepStrictEqual(app.ports, [4000], "PORT becomes the service port; last value wins");
  assert.strictEqual(envValue(app, "API_KEY"), "quoted value");
  assert.strictEqual(envValue(app, "SINGLE"), "single # not comment");
  assert.strictEqual(envValue(app, "PLAIN"), "value");
  assert.strictEqual(envValue(app, "EMPTY"), "");
  assert.strictEqual(envValue(app, "MULTI"), "line one\nline two");
  assert.deepStrictEqual(dbKinds(plan), ["postgres"], "DATABASE_URL scheme detects a database");
  assert.ok(plan.warnings.some((w) => w.includes("PORT is set more than once")));
  assert.ok(plan.warnings.some((w) => w.includes("Line 9")), "invalid lines reported by number");
  assert.ok(!JSON.stringify(plan.warnings).includes(SECRET_VALUE), "warnings never contain values");
  assert.ok(!JSON.stringify(plan.warnings).includes("pass@host"), "warnings never contain connection strings");
  ok("quotes, export, comments, duplicates, multi-line values, PORT, DB detection");

  const redacted = redactPlanForDisplay(plan);
  assert.strictEqual(envValue(redacted.services[0], "SESSION_SECRET"), "[redacted]");
  assert.strictEqual(envValue(redacted.services[0], "EMPTY"), "", "empty values stay empty");
  assert.strictEqual(envValue(plan.services[0], "SESSION_SECRET"), SECRET_VALUE, "original plan is not mutated");
  assert.ok(!JSON.stringify(redacted).includes(SECRET_VALUE));
  ok("redactPlanForDisplay redacts values without mutating the plan");

  assert.throws(() => parseEnvText("# only comments\n"), MigrationImportError);
  assert.throws(() => parseEnvText("A=" + "x".repeat(MIGRATION_MAX_BYTES)), MigrationImportError);
  ok("empty env text and oversize imports are rejected");
}

// ─── Docker Compose ───────────────────────────────────────────────────────────

console.log("\n[2] Docker Compose");
{
  const plan = parseDockerCompose(
    [
      "name: shop",
      "services:",
      "  web:",
      "    build:",
      "      context: ./web",
      "      dockerfile: Dockerfile.prod",
      "      args:",
      "        - NEXT_PUBLIC_URL=https://example.com",
      "    ports:",
      '      - "8080:3000"',
      '      - "127.0.0.1:9090:9090/tcp"',
      "      - 3001",
      "    environment:",
      "      - NODE_ENV=production",
      `      - SESSION_SECRET=${SECRET_VALUE}`,
      "      - FROM_HOST",
      "    depends_on:",
      "      db:",
      "        condition: service_healthy",
      "      cache:",
      "        condition: service_started",
      "    volumes:",
      "      - uploads:/data/uploads",
      "      - ./local:/app/local",
      "    command: node server.js",
      "  worker:",
      "    image: ghcr.io/acme/worker:1.2.3",
      "    environment:",
      "      QUEUE: emails",
      "      REDIS_URL: redis://cache:6379",
      "    depends_on: [cache]",
      "    privileged: true",
      "  db:",
      "    image: postgres:16-alpine",
      "    environment:",
      "      POSTGRES_PASSWORD: hunter2",
      "    volumes:",
      "      - db-data:/var/lib/postgresql/data",
      "  cache:",
      "    image: redis:7-alpine",
      "  legacy:",
      "    image: mysql:8",
      "volumes:",
      "  uploads:",
      "  db-data:",
    ].join("\n")
  );
  assert.strictEqual(plan.source, "docker-compose");
  assert.strictEqual(plan.name, "shop");
  assert.deepStrictEqual(plan.services.map((s) => s.name), ["web", "worker", "db", "cache", "legacy"]);

  const web = plan.services[0];
  assert.strictEqual(web.build, "./web (dockerfile: Dockerfile.prod)");
  assert.deepStrictEqual(web.ports, [3000, 9090, 3001], "container ports kept, host mappings dropped");
  assert.strictEqual(envValue(web, "NODE_ENV"), "production");
  assert.strictEqual(envValue(web, "FROM_HOST"), "", "valueless env entries are kept empty");
  assert.deepStrictEqual(web.dependsOn, ["db", "cache"], "depends_on map form");
  assert.deepStrictEqual(web.volumes, ["uploads:/data/uploads", "./local:/app/local"]);
  assert.strictEqual(web.command, "node server.js");

  const worker = plan.services[1];
  assert.strictEqual(worker.image, "ghcr.io/acme/worker:1.2.3");
  assert.strictEqual(envValue(worker, "QUEUE"), "emails", "environment map form");
  assert.deepStrictEqual(worker.dependsOn, ["cache"], "depends_on flow list");

  assert.deepStrictEqual(dbKinds(plan).sort(), ["mysql", "postgres", "redis"]);
  assert.strictEqual(plan.databases.find((d) => d.kind === "postgres")?.serviceName, "db");

  const warnings = plan.warnings.join("\n");
  assert.ok(warnings.includes("build args are not copied"));
  assert.ok(warnings.includes("bind mount"));
  assert.ok(warnings.includes('"privileged" is not supported'));
  assert.ok(warnings.includes("FROM_HOST has no value"));
  assert.ok(!warnings.includes(SECRET_VALUE) && !warnings.includes("hunter2"), "no secret values in warnings");
  assert.ok(!JSON.stringify(redactPlanForDisplay(plan)).includes(SECRET_VALUE));
  ok("build/image, ports, env list+map, depends_on, volumes, DB images, warnings");

  const interpolated = parseDockerCompose(
    ["services:", "  app:", "    image: acme/app:${TAG:-latest}", "    environment:", "      - TOKEN=${TOKEN}"].join("\n")
  );
  assert.ok(interpolated.warnings.some((w) => w.includes("interpolation")), "interpolation is flagged, not resolved");

  const anchored = parseDockerCompose(
    [
      "x-common: &common",
      "  restart: unless-stopped",
      "services:",
      "  app:",
      "    image: acme/app:1",
      "    <<: *common",
    ].join("\n")
  );
  assert.strictEqual(anchored.services[0].image, "acme/app:1");
  assert.ok(anchored.warnings.some((w) => w.includes("merge keys")), "merge keys are reported, not resolved");
  ok("interpolation and YAML merge keys warn instead of guessing");

  assert.throws(() => parseDockerCompose("services: {}\n"), MigrationImportError);
  assert.throws(() => parseDockerCompose("just a string\n"), MigrationImportError);
  assert.throws(() => parseDockerCompose(""), MigrationImportError);
  ok("empty or serviceless Compose files are rejected");
}

// ─── Platform JSON exports ────────────────────────────────────────────────────

console.log("\n[3] Railway / Render / Heroku JSON");
{
  const railway = parsePlatformExport({
    project: {
      name: "shop",
      services: {
        edges: [
          {
            node: {
              name: "api",
              source: { repo: "acme/api" },
              variables: { PORT: "8080", API_KEY: SECRET_VALUE },
            },
          },
          { node: { name: "postgres", source: { image: "postgres:16" }, variables: {} } },
        ],
      },
    },
  });
  assert.strictEqual(railway.source, "railway");
  assert.strictEqual(railway.name, "shop");
  assert.strictEqual(railway.services[0].build, "acme/api");
  assert.deepStrictEqual(railway.services[0].ports, [8080]);
  assert.deepStrictEqual(dbKinds(railway), ["postgres"]);
  assert.ok(!JSON.stringify(redactPlanForDisplay(railway)).includes(SECRET_VALUE));
  ok("Railway GraphQL-ish project shape (edges/node, source, variables)");

  const railwayJson = parsePlatformExport(
    JSON.stringify({
      build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
      deploy: { startCommand: "node dist/main.js", numReplicas: 2 },
    })
  );
  assert.strictEqual(railwayJson.source, "railway");
  assert.strictEqual(railwayJson.services[0].command, "node dist/main.js");
  assert.strictEqual(railwayJson.services[0].build, ". (dockerfile: Dockerfile)");
  assert.ok(railwayJson.warnings.some((w) => w.includes("2 instances")));
  ok("railway.json single-service shape");

  const render = parsePlatformExport({
    services: [
      {
        type: "web",
        name: "web",
        runtime: "node",
        buildCommand: "npm run build",
        startCommand: "npm start",
        numInstances: 3,
        envVars: [
          { key: "NODE_ENV", value: "production" },
          { key: "DATABASE_URL", fromDatabase: { name: "shop-db", property: "connectionString" } },
          { key: "SESSION_SECRET", generateValue: true },
        ],
        disk: { name: "data", mountPath: "/data", sizeGB: 10 },
      },
      { type: "cron", name: "nightly", schedule: "0 3 * * *", startCommand: "node cron.js", envVars: [] },
    ],
    databases: [{ name: "shop-db", databaseName: "shop", plan: "starter" }],
  });
  assert.strictEqual(render.source, "render");
  assert.strictEqual(render.services[0].command, "npm start");
  assert.strictEqual(envValue(render.services[0], "NODE_ENV"), "production");
  assert.strictEqual(envValue(render.services[0], "DATABASE_URL"), "", "wired vars arrive empty, to reconnect");
  assert.deepStrictEqual(render.services[0].volumes, ["/data"]);
  assert.deepStrictEqual(dbKinds(render), ["postgres"]);
  const renderWarnings = render.warnings.join("\n");
  assert.ok(renderWarnings.includes("wired to another service/database"));
  assert.ok(renderWarnings.includes("persistent disk"));
  assert.ok(renderWarnings.includes("scheduled/cron"));
  assert.ok(renderWarnings.includes("no data is copied"));
  ok("Render blueprint shape (envVars, fromDatabase, disk, databases, cron)");

  const heroku = parsePlatformExport({
    name: "shop",
    stack: "heroku-24",
    formation: { web: { quantity: 2 }, worker: { quantity: 1 } },
    addons: [{ plan: "heroku-postgresql:essential-0" }, { plan: "heroku-redis:mini" }, { plan: "papertrail:choklad" }],
    env: {
      SESSION_SECRET: { required: true },
      BRAND: { value: "Shop", required: false },
    },
  });
  assert.strictEqual(heroku.source, "heroku");
  assert.deepStrictEqual(heroku.services.map((s) => s.name), ["web", "worker"]);
  assert.strictEqual(envValue(heroku.services[0], "BRAND"), "Shop", "app.json env defaults attach to first process");
  assert.strictEqual(envValue(heroku.services[0], "SESSION_SECRET"), "");
  assert.deepStrictEqual(dbKinds(heroku).sort(), ["postgres", "redis"]);
  assert.ok(heroku.warnings.some((w) => w.includes("SESSION_SECRET is required")));
  assert.ok(heroku.warnings.some((w) => w.includes("papertrail")));
  ok("Heroku app.json shape (formation, addons, env specs)");

  const configVars = parsePlatformExport({ DATABASE_URL: "postgres://h/db", REDIS_URL: "redis://h:6379", PORT: "5000" }, "heroku");
  assert.strictEqual(configVars.source, "heroku");
  assert.deepStrictEqual(configVars.services[0].ports, [5000]);
  assert.deepStrictEqual(dbKinds(configVars).sort(), ["postgres", "redis"]);
  ok("flat config-vars map with an explicit source hint");

  const genericList = parsePlatformExport([
    { key: "A", value: "1" },
    { name: "B", value: "2" },
  ]);
  assert.strictEqual(genericList.source, "json");
  assert.strictEqual(envValue(genericList.services[0], "B"), "2");

  assert.throws(() => parsePlatformExport("{not json"), MigrationImportError);
  assert.throws(() => parsePlatformExport({ unrelated: true }), MigrationImportError);
  assert.throws(() => parsePlatformExport(42), MigrationImportError);
  ok("generic JSON fallback; invalid or unrecognizable exports are rejected");
}

// ─── Auto-detection ───────────────────────────────────────────────────────────

console.log("\n[4] Auto-detection");
{
  assert.strictEqual(parseMigrationInput("A=1\nB=2").source, "env");
  assert.strictEqual(
    parseMigrationInput("services:\n  app:\n    image: acme/app:1\n").source,
    "docker-compose"
  );
  assert.strictEqual(parseMigrationInput('{"A":"1"}').source, "json");
  assert.strictEqual(parseMigrationInput("A=1", "heroku").source, "heroku", "platform hint labels env text");
  assert.strictEqual(
    parseMigrationInput('{"services":[{"name":"api","variables":{}}]}', "railway").source,
    "railway"
  );
  assert.throws(() => parseMigrationInput("   "), MigrationImportError);
  ok("JSON / Compose / env detection and hint overrides");
}

console.log(`\n✔ migration importers: ${passed} checks passed`);
