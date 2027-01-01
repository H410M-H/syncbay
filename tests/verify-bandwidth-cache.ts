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
  console.log("bandwidth cache ok");
}
void run();
