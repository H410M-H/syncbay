/** Bandwidth: CDN-shared caching must stay on tenant static/image + brand assets. */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import nextConfig from "../next.config";
import {
  HTML_MICROCACHE_CONTROL,
  isHtmlMicroCacheRequest,
  isHtmlMicroCacheResponse,
} from "../src/lib/edge/html-microcache";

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
  // Anonymous public-HTML micro-cache: eligible only with no identity signal.
  assert.ok(HTML_MICROCACHE_CONTROL.includes("s-maxage=120"), "html micro-cache ttl");
  assert.ok(proxy.includes('"tenant-html-microcache"'), "html micro-cache fetch-through");
  const anon = (pathname: string, headers: Record<string, string> = {}, qs = "") =>
    isHtmlMicroCacheRequest({
      method: "GET",
      pathname,
      searchParams: new URLSearchParams(qs),
      headers: new Headers({ accept: "text/html", ...headers }),
    });
  assert.ok(anon("/"), "anon home eligible");
  assert.ok(anon("/shop"), "anon shop eligible");
  assert.ok(anon("/products/blue-shoe", {}, "page=2"), "anon product eligible");
  assert.ok(!anon("/", { cookie: "cart=1" }), "cookie request never shared-cached");
  assert.ok(!anon("/", { authorization: "Bearer x" }), "auth request never shared-cached");
  assert.ok(!anon("/", { rsc: "1" }), "RSC payload never document-cached");
  assert.ok(!anon("/cart"), "cart bypass");
  assert.ok(!anon("/checkout"), "checkout bypass");
  assert.ok(!anon("/admin/products"), "admin bypass");
  assert.ok(!anon("/account/orders"), "account bypass");
  assert.ok(!anon("/api/products"), "api bypass");
  assert.ok(!anon("/", {}, "token=abc"), "credential query bypass");
  assert.ok(!anon("/logo.png"), "non-document bypass");
  const html = (extra: Record<string, string> = {}) =>
    new Headers({ "content-type": "text/html; charset=utf-8", ...extra });
  assert.ok(isHtmlMicroCacheResponse(200, html()), "anon 200 html cacheable");
  assert.ok(!isHtmlMicroCacheResponse(200, html({ "set-cookie": "session=1" })), "set-cookie never cached");
  assert.ok(!isHtmlMicroCacheResponse(200, html({ "cache-control": "no-store" })), "no-store respected");
  assert.ok(!isHtmlMicroCacheResponse(302, html()), "redirect never cached");
  assert.ok(!isHtmlMicroCacheResponse(200, new Headers({ "content-type": "application/json" })), "json never html-cached");
  console.log("bandwidth cache ok");
}
void run();
