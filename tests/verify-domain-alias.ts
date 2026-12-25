import assert from "node:assert";
import { classifyHostname } from "../src/lib/domains/alias";

assert.equal(classifyHostname("dev-portfolio.syncbay.app").kind, "platform-alias");
assert.equal(classifyHostname("https://Dev-Portfolio.Syncbay.App/").kind, "platform-alias");
assert.equal(classifyHostname("app.example.com").kind, "custom");
for (const bad of ["syncbay.app", "www.syncbay.app", "runner.syncbay.app", "a.b.syncbay.app", "-bad.syncbay.app", "localhost", "x.localhost", ""]) {
  const r = classifyHostname(bad);
  assert.equal(r.kind, "invalid", bad);
  if (r.kind === "invalid") assert.ok(r.reason.length > 10, bad);
}
console.log("domain alias classification: ok");
