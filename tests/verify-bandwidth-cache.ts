/** Bandwidth: CDN-shared caching must stay on tenant static/image + brand assets. */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import nextConfig from "../next.config";

async function run() {
  const proxy = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  assert.ok(proxy.includes('s-maxage=31536000, immutable'), "tenant _next/static s-maxage");
  assert.ok(proxy.includes('"CDN-Cache-Control", "public, s-maxage=31536000'), "tenant static CDN header");
  assert.ok(proxy.includes("s-maxage=604800"), "tenant image s-maxage");
  assert.ok(proxy.includes('"private, no-cache, must-revalidate"'), "documents stay private");
  const rules = await nextConfig.headers!();
  const brand = rules.find((r) => r.headers.some((h) => h.key === "Cache-Control"));
  assert.ok(brand, "brand asset cache rule");
  assert.ok(brand!.has?.[0]?.type === "host", "brand rule host-scoped, not tenants");
  assert.ok(proxy.includes('"tenant-static"'), "tenant public static fetch-through");
  assert.ok(proxy.includes('target.pathname === "/_next/image"'), "tenant image optimizer cached");
  assert.ok(proxy.includes('!req.headers.get("cookie")'), "no public cache for cookie requests");
  for (const f of ["src/app/api/status/route.ts", "src/app/api/github-stars/route.ts", "src/app/api/v1/openapi.json/route.ts"]) {
    assert.ok(readFileSync(new URL(`../${f}`, import.meta.url), "utf8").includes("CDN-Cache-Control"), `${f} CDN cache`);
  }
  assert.ok(
    readFileSync(new URL("../src/app/api/geo/locate/route.ts", import.meta.url), "utf8").includes("private, no-store"),
    "geo locate (client IP) never shared-cached"
  );
  console.log("bandwidth cache ok");
}
void run();
