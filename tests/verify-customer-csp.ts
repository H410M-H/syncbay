/**
 * Verification: control-plane security headers must not land on customer
 * service responses.
 *
 * Customer apps are proxied through this Next.js app on *.syncbay.app /
 * custom domains (src/proxy.ts). When next.config headers() applied to every
 * host, the strict control-plane CSP (connect-src 'self' + a few platform
 * origins) was served with customer pages and blocked their own external
 * fetches — e.g. a drei <Environment preset="sunset"> HDR from
 * raw.githack.com. The uncaught load error crashed hydration and the styled
 * page was replaced by "This page couldn't load" ~2 s after rendering.
 *
 * Pure: imports next.config only, no network/database.
 */

import assert from "node:assert";
import nextConfig from "../next.config";
import { readFileSync } from "node:fs";

let passed = 0;
function step(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✔ ${name}`);
}

async function run() {
  console.log("Customer CSP scoping");
  assert.ok(nextConfig.headers, "headers() defined");
  const rules = await nextConfig.headers();
  const rule = rules.find((r) => r.headers.some((h) => h.key === "Content-Security-Policy"))!;
  assert.ok(rule, "security-headers rule present");

  step("security headers are host-scoped (has: host), not applied to every host", () => {
    assert.ok(rule.has && rule.has.length === 1, "exactly one has condition");
    assert.strictEqual(rule.has[0].type, "host");
    assert.ok(rule.has[0].value, "host pattern present");
  });

  const pattern = new RegExp(rule.has![0].value as string);
  step("control-plane hosts still get the strict CSP", () => {
    for (const host of [
      "syncbay.app",
      "www.syncbay.app",
      "cname.syncbay.app",
      "localhost",
      "127.0.0.1",
      "syncbay-abc123-syncbay.vercel.app",
      "main.d123.amplifyapp.com",
    ]) {
      assert.ok(pattern.test(host), `${host} should match`);
    }
    const csp = rule.headers.find((h) => h.key === "Content-Security-Policy");
    assert.ok(csp && csp.value.includes("connect-src 'self'"), "strict CSP retained");
  });

  step("customer service hosts do NOT match (their own headers pass through)", () => {
    for (const host of [
      "web-production.syncbay.app",
      "my-app-production.syncbay.app",
      "app.customer-example.com",
      "web.localhost",
      "syncbay.app.evil.example",
      "notsyncbay.app",
    ]) {
      assert.ok(!pattern.test(host), `${host} should not match`);
    }
  });

  step("customer documents are no-cache (no stale CSP doc on Android)", () => {
    const proxy = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
    assert.ok(proxy.includes('"private, no-cache, must-revalidate"'));
    assert.ok(proxy.includes('rewritten.headers.delete("content-security-policy")'));
  });

  console.log(`\n${passed} checks passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
