/**
 * Developer contract: OpenAPI requestBody schemas for the main endpoints,
 * and syncbay.json parser unification (both shapes accepted by both parsers).
 */
import assert from "node:assert/strict";
import { buildOpenApiSpec } from "../src/lib/api/openapi-spec";
import { generateStarterManifest, parseManifest } from "../src/lib/manifest/parser";
import { parseTemplateManifest } from "../src/lib/templates/manifest";

// --- OpenAPI ---
const spec = buildOpenApiSpec() as any;
assert.equal(spec.openapi, "3.1.0");
assert.equal(spec.servers[0].url, "https://www.syncbay.app/api/v1");
for (const path of ["/projects", "/services", "/deployments", "/databases", "/tokens"]) {
  const post = spec.paths[path]?.post;
  assert.ok(post, `${path} POST documented`);
  assert.ok(post.requestBody?.content?.["application/json"]?.schema, `${path} POST has requestBody schema`);
  assert.ok(post.responses?.[201] || post.responses?.[202], `${path} POST documents success`);
}
const schemas = spec.components.schemas;
assert.deepEqual(schemas.CreateProjectRequest.required, ["name"]);
assert.deepEqual(schemas.CreateServiceRequest.required, ["projectId", "name"]);
assert.deepEqual(schemas.CreateDatabaseRequest.required, ["name", "projectId"]);
assert.ok(schemas.CreateDeploymentRequest.properties.serviceId, "deployment serviceId documented");
assert.deepEqual(schemas.CreateTokenRequest.properties.scope.enum, ["READ_ONLY", "DEPLOY_ONLY", "FULL_ACCESS"]);
assert.equal(schemas.CreateTokenRequest.properties.expiresInDays.maximum, 365);
assert.ok(schemas.Error, "error schema present");
// No legacy OpenAPI 3.0 nullable keyword anywhere.
assert.ok(!JSON.stringify(spec).includes('"nullable"'), "no nullable keyword in 3.1 spec");

// --- Manifest unification ---
// Template shape through the CLI parser.
const fromTemplate = parseManifest({
  name: "My App",
  port: 8080,
  healthcheckPath: "/healthz",
  services: [{ type: "postgres" }, { type: "valkey", env: "CACHE_URL" }],
  env: [{ key: "APP_NAME", default: "demo" }, { key: "SECRET_KEY", required: true, secret: true }],
});
assert.equal(fromTemplate.services[0].run.port, 8080);
assert.equal(fromTemplate.services[0].healthcheck.path, "/healthz");
assert.equal(fromTemplate.services[0].env.APP_NAME, "demo");
assert.deepEqual(fromTemplate.databases.map((d) => d.provider), ["POSTGRES", "REDIS"]);

// CLI shape (the starter manifest) through the template parser.
const starter = generateStarterManifest("demo-app");
const fromCli = parseTemplateManifest(JSON.stringify(starter));
assert.equal(fromCli.port, 3000);
assert.equal(fromCli.healthcheckPath, "/health");
assert.deepEqual(fromCli.services.map((s) => s.type), ["postgres"]);
assert.equal(fromCli.services[0].env, "DATABASE_URL");
assert.ok(fromCli.env.some((e) => e.key === "NODE_ENV" && e.default === "production"));

// Native shapes still parse as before.
assert.equal(parseManifest(JSON.stringify(starter)).project, "demo-app");
assert.equal(parseTemplateManifest({ port: 4000 }).port, 4000);
assert.throws(() => parseManifest('{"version":"1"}'), /Manifest validation failed/);

console.log("verify-developer-contract: all assertions passed");
