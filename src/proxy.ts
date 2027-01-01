import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";
import { sanitizeForwardedHeaders } from "@/lib/edge/forward-headers";
import { resolveServiceRoute } from "@/lib/edge/service-registry";
import { recordServiceRequest } from "@/lib/scale/activity";
import { enforceWaf } from "@/lib/edge/waf";
import { selectCanaryUpstream } from "@/lib/edge/canary";
import { runnerProxyHeaders, stripRunnerProxyHeaders } from "@/lib/edge/proxy-auth-edge";
import { RESERVED_PLATFORM_SUBDOMAINS } from "@/lib/domains/alias";
import { imageProxyKey } from "@/lib/edge/image-fallback";
import {
  HTML_MICROCACHE_CDN_CONTROL,
  HTML_MICROCACHE_CONTROL,
  isHtmlMicroCacheRequest,
  isHtmlMicroCacheResponse,
} from "@/lib/edge/html-microcache";

/**
 * Syncbay edge proxy, exported through Next.js middleware.
 *
 * Service hosts are `*.syncbay.app`, `*.localhost` and hosts that resolve as
 * registered custom domains. Routes come from the two-tier registry: a short
 * TTL L1 cache hydrated from the shared L2 store (Upstash / Postgres) on a miss.
 */

// Platform paths that stay on the control plane even on a service host: the
// cold-start splash itself, its wake button, and its deployment-log SSE
// stream (all called relative to the tenant hostname by the splash page).
// Every other path on a service host — including /api/* such as a tenant
// app's own /api/trpc or /api/auth — belongs to the deployed app and is
// rewritten to its upstream. Control-plane hosts pass everything through
// below, so platform /api/* needs no host-blind bypass list (that list
// intercepted tenant API routes with the platform NextAuth/tRPC handlers).
const PLATFORM_ONLY_PREFIXES = ["/api/v1/services/wake", "/service-preview"];
const PLATFORM_ONLY_PATTERN = /^\/api\/deployments\/[^/]+\/logs\/stream$/;

/**
 * Pathname forwarded to a tenant upstream. Exact by default — trailing
 * slashes and /backend/*, /api/* segments belong to the tenant app
 * (Django/Next/etc.), never platform-normalised.
 *
 * One exception: Cloudflare image-resizing URLs (`/cdn-cgi/image/<opts>/<src>`)
 * emitted by tenant image loaders. syncbay.app is not behind Cloudflare
 * resizing for tenant hosts, so the raw path 404/500s in the app. Serve the
 * original instead: strip the cdn-cgi prefix and forward the inner source
 * path to the same tenant. Absolute sources (pre-migration storefront host,
 * e.g. https://old.example/api/images/products/x.webp) collapse to their
 * pathname so the tenant's own image proxy serves the migrated object —
 * never fetch the foreign host (SSRF / cross-tenant isolation).
 */
export function tenantUpstreamPathname(pathname: string): string {
  const prefix = "/cdn-cgi/image/";
  if (!pathname.startsWith(prefix)) return pathname;
  const rest = pathname.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash === -1) return pathname;
  const src = rest.slice(slash + 1);
  if (!src) return pathname;
  if (/^https?:\/\//i.test(src)) {
    try {
      return new URL(src).pathname;
    } catch {
      return pathname;
    }
  }
  return src.startsWith("/") ? src : `/${src}`;
}

function isPlatformOnlyPath(pathname: string): boolean {
  return (
    PLATFORM_ONLY_PATTERN.test(pathname) ||
    PLATFORM_ONLY_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  );
}

const CONTROL_PLANE_HOSTS = new Set(["syncbay.app", "www.syncbay.app", "cname.syncbay.app", "localhost"]);

/**
 * Platform subdomains that are never customer services (generated service hosts are
 * always `<service>-<env>.syncbay.app`, and custom-domain registration rejects
 * `*.syncbay.app`). When the `*.syncbay.app` wildcard is attached to the control
 * plane (Vercel), these names only reach this proxy if their explicit DNS record is
 * missing and the wildcard captured them — answer with that diagnosis instead of a
 * service splash or a platform DEPLOYMENT_NOT_FOUND page. `runner` is the important
 * one: it must have an explicit record to the runner host (EC2/Caddy), which always
 * wins over the wildcard.
 */

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** Graceful edge answer for a platform host with no service behind it. */
function unknownServiceResponse(req: NextRequest, host: string, subdomain: string): NextResponse {
  const reserved = RESERVED_PLATFORM_SUBDOMAINS.has(subdomain);
  const status = reserved ? 503 : 404;
  const message = reserved
    ? `${host} is a reserved Syncbay platform host, not a customer service, and it reached the control plane. ` +
      `Its explicit DNS record is missing or wrong, so the *.syncbay.app wildcard captured it; ` +
      (subdomain === "runner"
        ? "point runner.syncbay.app at the runner host (EC2/Caddy) with an explicit record."
        : "add an explicit DNS record for it or remove the wildcard capture.")
    : `No Syncbay service is deployed at ${host}. Check the address, or deploy a service to claim this subdomain.`;
  const headers = { "Cache-Control": "no-store", "x-syncbay-edge": reserved ? "reserved-host" : "unknown-service" };
  if ((req.headers.get("accept") || "").includes("text/html")) {
    const title = reserved ? "Platform host misrouted" : "Service not found";
    return new NextResponse(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${title} · Syncbay</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0b0d12;color:#e6e8ee}` +
        `main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.4rem;margin:0 0 .5rem}p{color:#9aa3b2;line-height:1.5}code{color:#e6e8ee}</style></head>` +
        `<body><main><h1>${title}</h1><p>${escapeHtml(message)}</p><p><code>${escapeHtml(host)}</code></p></main></body></html>`,
      { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } }
    );
  }
  return NextResponse.json(
    { error: reserved ? "Reserved platform host" : "Service not found", message, host, subdomain },
    { status, headers }
  );
}

/** Lower-cased host without port; IPv6 literals keep their brackets. */
function extractHost(raw: string): string {
  const value = raw.split(",")[0].trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.split(":")[0];
}

function isIpAddress(host: string): boolean {
  return host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

function deploymentHosts(): string[] {
  return [process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_APP_URL]
    .filter((v): v is string => Boolean(v))
    .map((v) => extractHost(v.replace(/^https?:\/\//i, "")));
}

function isControlPlaneHost(host: string): boolean {
  return (
    !host ||
    CONTROL_PLANE_HOSTS.has(host) ||
    isIpAddress(host) ||
    host.endsWith(".amplify.app") ||
    host.endsWith(".amplifyapp.com") ||
    host.endsWith(".vercel.app") ||
    deploymentHosts().includes(host)
  );
}

/** `<sub>` for `<sub>.syncbay.app` / `<sub>.localhost`, otherwise null. */
function platformSubdomain(host: string): string | null {
  for (const suffix of [".syncbay.app", ".localhost"]) {
    if (host.endsWith(suffix) && host.length > suffix.length) return host.slice(0, -suffix.length);
  }
  return null;
}

function passThrough(req: NextRequest) {
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-pathname", req.nextUrl.pathname);
  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

async function proxyInner(req: NextRequest, event?: NextFetchEvent) {
  // x-forwarded-host is visitor-spoofable unless a trusted ingress sets it.
  // On Vercel (and behind a direct ALB) the Host header is authoritative, so
  // ignore the forwarded value there even if INGRESS_PROVIDER was copied over.
  // Other ingress (Cloudflare/Amplify) may rewrite Host, so it stays trusted.
  const trustForwardedHost = !process.env.VERCEL && process.env.INGRESS_PROVIDER !== "alb";
  const host = extractHost((trustForwardedHost ? req.headers.get("x-forwarded-host") || req.headers.get("host") : req.headers.get("host")) || "");
  const { pathname } = req.nextUrl;

  if (isControlPlaneHost(host)) {
    if (pathname.startsWith("/_next") || pathname === "/favicon.ico") {
      return NextResponse.next();
    }
    return passThrough(req);
  }

  // Splash/wake/log-stream stay platform-side on service hosts (see above).
  if (isPlatformOnlyPath(pathname)) {
    return NextResponse.next();
  }

  const platformSub = platformSubdomain(host);
  // Platform service hosts are a single label (`<service>-<env>.syncbay.app`); a
  // multi-label host can only be wildcard/DNS confusion, never a service.
  if (platformSub !== null && platformSub.includes(".")) {
    return unknownServiceResponse(req, host, platformSub);
  }
  // Reserved platform names are never services; reaching the proxy means the
  // wildcard captured a host whose explicit DNS record is missing (see above).
  if (platformSub !== null && host.endsWith(".syncbay.app") && RESERVED_PLATFORM_SUBDOMAINS.has(platformSub)) {
    return unknownServiceResponse(req, host, platformSub);
  }
  // Custom domains are service hosts only when they resolve to a registered route
  const route = await resolveServiceRoute(host);
  if (platformSub === null && !route) {
    // A non-control-plane host reaching this proxy is a tenant custom domain
    // attached to the deployment. If no verified Domain row routes it, answer
    // unknown-service — never pass through to the Syncbay landing page, which
    // masked a broken tenant claim as a healthy 200 (executivemochi.pk served
    // the control-plane homepage while its store was unreachable).
    return unknownServiceResponse(req, host, host);
  }
  // Unknown *.syncbay.app subdomain: a graceful Syncbay 404, not a splash that
  // implies a deployment is coming and not the platform's DEPLOYMENT_NOT_FOUND.
  // (*.localhost keeps the splash: local dev registers routes in-process.)
  if (platformSub !== null && host.endsWith(".syncbay.app") && !route) {
    return unknownServiceResponse(req, host, platformSub);
  }

  const subdomain = platformSub ?? host;

  // Return health check response for container probes reflecting real service status
  if (pathname === "/health" || pathname === "/healthz") {
    if (route && (route.status === "FAILED" || route.status === "CRASHED")) {
      return NextResponse.json(
        {
          error: "Bad Gateway",
          message: `Service is in ${route.status} state`,
          subdomain,
          timestamp: new Date().toISOString(),
        },
        { status: 502, headers: { "Cache-Control": "no-store" } }
      );
    }

    // If the service is booting, building, deploying, sleeping, or not yet registered,
    // return HTTP 503 to prevent premature splash screen redirect reload loops.
    if (!route || route.status !== "ACTIVE") {
      const currentStatus = route ? route.status : "BOOTING";
      const isReconnecting = currentStatus === "RECONNECTING";
      return NextResponse.json(
        {
          status: isReconnecting ? "reconnecting" : "starting",
          serviceStatus: currentStatus,
          subdomain,
          message: isReconnecting
            ? "Edge tunnel ingress is reconnecting. Restoring connection."
            : `Service is currently ${currentStatus}. Container probe warming up.`,
          runtime: "Syncbay Edge Container Fabric",
          edgePop: "iad1",
          timestamp: new Date().toISOString(),
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json({
      status: "healthy",
      subdomain,
      runtime: "Syncbay Edge Container Fabric",
      edgePop: "iad1",
      protocol: "HTTP/2",
      timestamp: new Date().toISOString(),
    }, { headers: { "Cache-Control": "no-store" } });
  }

  const wafBlock = await enforceWaf(req, host);
  if (wafBlock) return wafBlock;

  // Return 502 Bad Gateway if service has crashed or failed
  if (route && (route.status === "FAILED" || route.status === "CRASHED")) {
    return NextResponse.json(
      {
        error: "Bad Gateway",
        message: `Service is in ${route.status} state`,
        subdomain,
        timestamp: new Date().toISOString(),
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  // If active: transparently proxy/forward to upstream origin container
  if (route && route.status === "ACTIVE") {
    const activity = recordServiceRequest(host); // scale-to-zero last-request (debounced 30 s, never throws)
    if (activity) event?.waitUntil(activity);
    let upstreamBase = route.upstreamUrl || (route.targetPort ? `http://127.0.0.1:${route.targetPort}` : undefined);
    let targetPort = route.targetPort;
    const canary = await selectCanaryUpstream(req, host, upstreamBase);
    if (canary) [upstreamBase, targetPort] = [canary.upstreamUrl, canary.targetPort];
    // Replica load balancing: when several healthy upstreams serve this
    // hostname, pick by weight (deterministic per-request hash of host+path
    // keeps a client's page and its /api/* calls on one replica).
    let replicaRunnerUrl: string | undefined;
    if (!canary && route.upstreams && route.upstreams.length > 1) {
      const healthy = route.upstreams.filter((u) => u.healthy !== false && (u.upstreamUrl || u.targetPort));
      if (healthy.length > 1) {
        const totalWeight = healthy.reduce((sum, u) => sum + Math.max(u.weight ?? 1, 0.01), 0);
        let hash = 0;
        const key = `${host}${pathname}`;
        for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
        let pick = (hash / 0xffffffff) * totalWeight;
        const chosen = healthy.find((u) => (pick -= Math.max(u.weight ?? 1, 0.01)) <= 0) ?? healthy[0];
        upstreamBase = chosen.upstreamUrl || `http://127.0.0.1:${chosen.targetPort}`;
        targetPort = chosen.targetPort ?? targetPort;
        replicaRunnerUrl = chosen.runnerUrl;
      }
    }
    // Affinity: tenant traffic goes to the runner that hosts the container,
    // never blindly to the single legacy RUNNER_URL (wrong port space).
    const runnerUrl = replicaRunnerUrl || route.runnerUrl || process.env.RUNNER_URL;

    let viaRunner = false;
    if (upstreamBase && upstreamBase.includes("127.0.0.1") && runnerUrl && !route.isLocal && process.env.RUNNER_FORCE_LOCAL !== "true") {
       if (!targetPort) {
          const portMatch = upstreamBase.match(/:(\d+)/);
          if (portMatch) targetPort = parseInt(portMatch[1], 10);
       }
       upstreamBase = runnerUrl.replace(/\/$/, '');
       viaRunner = true;
    }

    if (upstreamBase) {
      try {
        const upstream = new URL(upstreamBase);
        const target = new URL(req.url);
        target.protocol = upstream.protocol;
        target.hostname = upstream.hostname;
        target.port = upstream.port;
        target.pathname = tenantUpstreamPathname(pathname);
        target.search = req.nextUrl.search;

        // Customer apps must never receive Syncbay session cookies, and visitors must not choose
        // the runner's target port or bring their own proxy token (both are set below only).
        const requestHeaders = stripRunnerProxyHeaders(sanitizeForwardedHeaders(new Headers(req.headers)));
        target.searchParams.delete("__sb_port");
        // Never trusted for routing (see host selection above) and never
        // forwarded: a visitor-supplied value must not reach customer apps.
        target.searchParams.delete("__sb_host");
        if (viaRunner) {
          // Host-scope the shared CDN/Next cache key. Every tenant rewrites
          // to the same runner URL + pathname, differing only in headers
          // (x-target-port, x-forwarded-host) that are not part of the
          // cache key — so the first tenant to fill `/` (the portfolio)
          // was served, Age/X-Nextjs-Cache HIT, on every other tenant host
          // while ?cb=… correctly reached each tenant. Putting the tenant
          // host in the rewrite target query makes each tenant's entries
          // distinct. The runner strips __sb_host before the app sees the
          // URL (stripInternalProxyParams), so it never reaches the app,
          // its redirects, or the browser; the visitor-supplied value was
          // deleted above, so this cannot be spoofed into another tenant.
          target.searchParams.set("__sb_host", host);
        }
        requestHeaders.set("x-forwarded-host", host);
        requestHeaders.set("x-pathname", pathname);
        requestHeaders.set("x-syncbay-upstream", upstreamBase);
        if (targetPort) {
          // Through the runner: x-target-port + x-syncbay-proxy-auth signed for this port
          // (src/lib/edge/proxy-auth.ts); runners 1.7.0+ refuse unsigned proxied requests.
          const proxyHeaders = viaRunner ? await runnerProxyHeaders(targetPort) : { "x-target-port": String(targetPort) };
          for (const [name, value] of Object.entries(proxyHeaders)) requestHeaders.set(name, value);
          requestHeaders.set("x-syncbay-port", String(targetPort));
          // The port travels in the signed x-target-port header only, never in
          // the query string: the runner forwarded ?__sb_port= to the app, and
          // a Next.js app's RSC canonicalisation redirect preserved it into
          // the browser URL (/?__sb_port=10004&_rsc=…), leaking the internal
          // port and sending the client router into a redirect/hard-nav loop
          // that surfaced as Chrome "This page couldn't load" ~2 s after the
          // styled page rendered. The signed header is proof enough — a
          // query-only request without it is refused by the runner anyway.
        }

        // Tenant image proxy (`/api/images/<key>`, incl. cdn-cgi URLs collapsed
        // above): fetch through so a tenant whose app-level storage env is
        // missing/invalid (emochipk: 500 "Failed to fetch image" while the
        // object exists in its linked Syncbay bucket and on the public
        // products host) falls back to that linked bucket, served by the
        // edge with platform keys that never enter the tenant container.
        // A working tenant image route is returned byte-for-byte; only a
        // 5xx (or unreachable upstream) triggers the fallback, and only
        // buckets in the owning service's project are consulted.
        const imageKey =
          req.method === "GET" || req.method === "HEAD" ? imageProxyKey(target.pathname) : null;
        if (imageKey) {
          let upstreamResponse: Response | null = null;
          try {
            // Target host/port come from the exact-host tenant registry, not the visitor; path only is visitor-controlled.
            upstreamResponse = await fetch(target.toString(), { // codeql[js/request-forgery]
              method: req.method,
              headers: requestHeaders,
              redirect: "manual",
            });
          } catch {
            upstreamResponse = null;
          }
          if (upstreamResponse && upstreamResponse.status < 500) {
            const headers = new Headers(upstreamResponse.headers);
            if (headers.has("content-encoding")) headers.delete("content-length");
            headers.delete("content-encoding");
            headers.delete("transfer-encoding");
            headers.delete("connection");
            headers.set("x-syncbay-edge", "tenant-image");
            // Public tenant images: shared-cache at the CDN so repeat views
            // do not re-fetch through the Vercel function (Fast Origin
            // Transfer). Tenant apps commonly send max-age=0 here.
            if (upstreamResponse.status === 200) {
              headers.set("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400");
              headers.set("CDN-Cache-Control", "public, s-maxage=604800, stale-while-revalidate=86400");
            }
            return new NextResponse(req.method === "HEAD" ? null : upstreamResponse.body, {
              status: upstreamResponse.status,
              headers,
            });
          }
          const { serveLinkedBucketImage } = await import("@/lib/edge/image-fallback");
          const linked = await serveLinkedBucketImage(host, imageKey);
          if (linked) {
            const headers = new Headers({
              "Content-Type": linked.contentType,
              "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy": "default-src 'none'; sandbox",
              "x-syncbay-edge": "linked-bucket-image",
            });
            if (linked.contentLength !== undefined) headers.set("Content-Length", String(linked.contentLength));
            if (linked.etag) headers.set("ETag", linked.etag);
            if (linked.etag && req.headers.get("if-none-match") === linked.etag) {
              return new NextResponse(null, { status: 304, headers });
            }
            return new NextResponse(req.method === "HEAD" ? null : linked.body, { status: 200, headers });
          }
          if (upstreamResponse) {
            const headers = new Headers(upstreamResponse.headers);
            if (headers.has("content-encoding")) headers.delete("content-length");
            headers.delete("content-encoding");
            headers.delete("transfer-encoding");
            headers.delete("connection");
            return new NextResponse(req.method === "HEAD" ? null : upstreamResponse.body, {
              status: upstreamResponse.status,
              headers,
            });
          }
          return NextResponse.json(
            { error: "Failed to fetch image" },
            { status: 502, headers: { "Cache-Control": "no-store", "x-syncbay-edge": "tenant-image-unreachable" } }
          );
        }

        // Tenant public static files outside /_next/static and /api/images
        // (public/ images, icons, fonts, unhashed css/js, /_next/image
        // optimizer): tenant apps commonly serve these max-age=0, so every
        // view re-fetched through Vercel (e.g. a 668 KB hero image, CDN
        // MISS each time). Fetch through like the image proxy so the long
        // shared-cache header is only applied to a verified 200 with no
        // Set-Cookie — never to a login redirect, error, or personalised
        // response. Range/media requests keep the plain rewrite below.
        const staticExt = (target.pathname.split(".").pop() || "").toLowerCase();
        const isStaticAsset =
          target.pathname === "/_next/image" ||
          ["png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "ico", "woff", "woff2", "ttf", "otf", "css", "js", "mjs"].includes(staticExt);
        if (
          isStaticAsset &&
          (req.method === "GET" || req.method === "HEAD") &&
          !req.headers.get("range") &&
          !req.headers.get("authorization") &&
          !target.pathname.startsWith("/api/") &&
          !target.pathname.startsWith("/backend/")
        ) {
          try {
            const upstreamResponse = await fetch(target.toString(), { // codeql[js/request-forgery]
              method: req.method,
              headers: requestHeaders,
              redirect: "manual",
            });
            const headers = new Headers(upstreamResponse.headers);
            if (headers.has("content-encoding")) headers.delete("content-length");
            headers.delete("content-encoding");
            headers.delete("transfer-encoding");
            headers.delete("connection");
            headers.set("x-syncbay-edge", "tenant-static");
            if (upstreamResponse.status === 200 && !headers.has("set-cookie") && !req.headers.get("cookie")) {
              const codeAsset = ["css", "js", "mjs"].includes(staticExt);
              headers.set(
                "Cache-Control",
                codeAsset
                  ? "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400"
                  : "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400"
              );
              headers.set(
                "CDN-Cache-Control",
                codeAsset
                  ? "public, s-maxage=3600, stale-while-revalidate=86400"
                  : "public, s-maxage=604800, stale-while-revalidate=86400"
              );
            }
            return new NextResponse(req.method === "HEAD" ? null : upstreamResponse.body, {
              status: upstreamResponse.status,
              headers,
            });
          } catch {
            // Unreachable upstream: fall through to the rewrite, which
            // surfaces the platform's normal gateway error.
          }
        }

        // Anonymous public-HTML micro-cache (Fast Origin Transfer): tenant
        // documents were private/no-cache, so every view ran this function
        // and proxied to the runner. Fetch through (like tenant-static) so
        // the shared-cache header is applied only to a verified anonymous
        // 200 text/html with no Set-Cookie — cookie/auth/RSC/cart/checkout/
        // admin requests and personalised responses keep the private
        // rewrite below. s-maxage=120 + SWR lets Vercel CDN and Cloudflare
        // (respect-origin) serve repeat views with no function invocation;
        // price/stock/deploy freshness lags at most ~2 minutes.
        if (
          !canary &&
          isHtmlMicroCacheRequest({
            method: req.method,
            pathname,
            searchParams: req.nextUrl.searchParams,
            headers: req.headers,
          })
        ) {
          try {
            const upstreamResponse = await fetch(target.toString(), { // codeql[js/request-forgery]
              method: req.method,
              headers: requestHeaders,
              redirect: "manual",
            });
            if (isHtmlMicroCacheResponse(upstreamResponse.status, upstreamResponse.headers)) {
              const headers = new Headers(upstreamResponse.headers);
              if (headers.has("content-encoding")) headers.delete("content-length");
              headers.delete("content-encoding");
              headers.delete("transfer-encoding");
              headers.delete("connection");
              headers.delete("content-security-policy");
              headers.set("Cache-Control", HTML_MICROCACHE_CONTROL);
              headers.set("CDN-Cache-Control", HTML_MICROCACHE_CDN_CONTROL);
              headers.set("Cloudflare-CDN-Cache-Control", HTML_MICROCACHE_CDN_CONTROL);
              headers.set("x-syncbay-edge", "tenant-html-microcache");
              return new NextResponse(req.method === "HEAD" ? null : upstreamResponse.body, {
                status: upstreamResponse.status,
                headers,
              });
            }
            // Not cacheable (redirect, error, Set-Cookie, no-store, non-HTML):
            // return the upstream response as-is (no second upstream hit),
            // with documents kept private exactly as the rewrite path does.
            const headers = new Headers(upstreamResponse.headers);
            if (headers.has("content-encoding")) headers.delete("content-length");
            headers.delete("content-encoding");
            headers.delete("transfer-encoding");
            headers.delete("connection");
            if ((headers.get("content-type") || "").toLowerCase().includes("text/html")) {
              headers.set("Cache-Control", "private, no-cache, must-revalidate");
              headers.delete("content-security-policy");
            }
            headers.set("x-syncbay-edge", "tenant-html-private");
            return new NextResponse(req.method === "HEAD" ? null : upstreamResponse.body, {
              status: upstreamResponse.status,
              headers,
            });
          } catch {
            // Unreachable upstream: fall through to the rewrite gateway error.
          }
        }

        const rewritten = NextResponse.rewrite(target, {
          request: {
            headers: requestHeaders,
          },
        });
        // Customer HTML/RSC must never be heuristically/shared cached: a
        // prerendered Next.js app sends s-maxage=31536000, which pinned a
        // stale document (with the old control-plane CSP) in Android Chrome
        // after the CSP fix shipped. Static assets keep their own caching.
        const accept = req.headers.get("accept") || "";
        const secFetchDest = req.headers.get("sec-fetch-dest") || "";
        // Extensionless GET/HEAD outside /api|/backend is a document/SPA
        // route even when Accept is */* (curl, bots, link previews) — those
        // were the requests the shared cache poisoned. Tenant APIs keep the
        // app's own Cache-Control; the __sb_host key above isolates them.
        const lastSegment = pathname.split("/").pop() || "";
        const looksLikeDocumentPath =
          !pathname.startsWith("/api/") && !pathname.startsWith("/backend/") && !lastSegment.includes(".");
        const isDocument =
          accept.includes("text/html") ||
          secFetchDest === "document" ||
          secFetchDest === "iframe" ||
          req.headers.get("rsc") === "1" ||
          req.headers.get("next-router-prefetch") === "1" ||
          ((req.method === "GET" || req.method === "HEAD") && looksLikeDocumentPath);
        if (pathname.startsWith("/_next/static/")) {
          // Content-hashed assets: cache hard at edge/browser, off the runner.
          // s-maxage/CDN-Cache-Control are required for the Vercel CDN to
          // store a function/rewrite response; max-age alone left every
          // tenant asset a CDN MISS re-fetched from the runner through
          // Vercel (Fast Origin Transfer). Content-hashed = safe to pin.
          rewritten.headers.set("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
          rewritten.headers.set("CDN-Cache-Control", "public, s-maxage=31536000, immutable");
        } else if (isDocument) {
          rewritten.headers.set("Cache-Control", "private, no-cache, must-revalidate");
          rewritten.headers.delete("content-security-policy");
        }
        return canary ? canary.applyCookie(rewritten) : rewritten;
      } catch {
        // If URL parsing fails, pass-through
        return NextResponse.next();
      }
    }

    // If active without specific upstream URL, pass-through
    return NextResponse.next();
  }

  // Static assets for the service preview page
  if (pathname.startsWith("/_next") || pathname === "/favicon.ico") {
    return NextResponse.next();
  }

  // If service status is not ACTIVE (QUEUED, BUILDING, DEPLOYING, SLEEPING, or unknown):
  // rewrite customer traffic to the dynamic service preview container route
  const url = req.nextUrl.clone();
  url.pathname = `/service-preview/${subdomain}`;
  url.searchParams.delete("__sb_host");
  if (route && route.status) {
    url.searchParams.set("status", route.status);
  }
  const splash = NextResponse.rewrite(url);
  // A cached splash would keep answering after the service turns ACTIVE.
  splash.headers.set("Cache-Control", "no-store");
  return splash;
}

/** Tenant/preview hosts (*.syncbay.app) must never be indexed (GSC duplicate/
 * canonical noise); claimed custom domains stay indexable. */
export async function proxy(req: NextRequest, event?: NextFetchEvent) {
  const res = await proxyInner(req, event);
  const host = extractHost(req.headers.get("host") || "");
  if (host.endsWith(".syncbay.app") && !CONTROL_PLANE_HOSTS.has(host)) {
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return res;
}
