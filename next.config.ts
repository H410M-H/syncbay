import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const securityHeaders = [
  // Strict HTTPS for 1 year, include subdomains
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
  // Prevent clickjacking
  { key: "X-Frame-Options", value: "DENY" },
  // Block MIME-type sniffing
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Disable referrer for cross-origin requests
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Restrict powerful browser APIs
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // CSP: allow own origins + trusted CDNs; report-only for iterating
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'", // unsafe-eval needed for Next.js dev; tighten in future
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://*.syncbay.app wss://*.syncbay.app https://api.github.com https://github.com https://api.stripe.com https://accounts.google.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.r2.cloudflarestorage.com",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self' https://github.com https://accounts.google.com",
    ].join("; "),
  },
  // Prevent cross-origin embedding
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy", value: "same-site" },
];

const nextConfig: NextConfig = {
  // Tenant hosts are rewritten to customer apps by src/proxy.ts: their paths
  // must reach the app byte-for-byte. Next's default 308 trailing-slash
  // redirect broke tenant backends (Django /backend/health/ -> SPA fallback)
  // before the proxy ever ran. Platform routes do not rely on the redirect.
  skipTrailingSlashRedirect: true,
  output: process.env.VERCEL ? undefined : "standalone",
  deploymentId: process.env.SYNCBAY_DEPLOYMENT_ID,
  images: {
    unoptimized: true,
  },
  serverExternalPackages: ["@prisma/client", "prisma"],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  webpack(config: any, { nextRuntime, dev }: { nextRuntime?: string; dev?: boolean }) {
    if (!dev) {
      // No incremental webpack filesystem cache in production builds.
      // Vercel restores .next/cache between deployments, and a restored
      // cache reproducibly produced route bundles missing Next's
      // patchFetch export: every cache-restored production build failed
      // at "Collecting page data" for /api/trpc/[trpc] with
      // "TypeError: (0 , g.patchFetch) is not a function", while the
      // same commits built READY with the cache skipped. A clean
      // compile is slower but deterministic.
      config.cache = false;
    }
    if (nextRuntime === "edge") {
      // ioredis and @prisma/client are Node.js-only packages that cannot be bundled
      // for the Edge runtime. Stub them so the build succeeds; runtime env-var guards
      // (PLATFORM_REDIS_URL, DATABASE_URL) prevent their APIs from being called in
      // the middleware compute (which is a self-contained bundle with no node_modules).
      config.resolve = config.resolve ?? {};
      config.resolve.alias = {
        ...(config.resolve.alias as Record<string, unknown>),
        ioredis: false,
        "@prisma/client": false,
        // node: URI scheme is not handled by Edge webpack; stub any transitive
        // dependencies that may still reach these built-ins via dynamic imports.
        "node:crypto": false,
        "node:dns": false,
        "node:dns/promises": false,
        "node:net": false,
        "node:tls": false,
        "node:fs": false,
        "node:path": false,
        "node:os": false,
        "node:stream": false,
        "node:buffer": false,
        "node:util": false,
        "node:events": false,
        "node:http": false,
        "node:https": false,
        "node:url": false,
        "node:zlib": false,
        "node:child_process": false,
        "node:worker_threads": false,
      };
    }
    return config;
  },
  async headers() {
    return [
      {
        // Control-plane hosts only. Customer services are proxied through this
        // app on *.syncbay.app / custom domains (src/proxy.ts rewrites), and
        // config headers otherwise land on their responses too: the strict
        // control-plane CSP blocked customer apps' own external fetches
        // (e.g. a drei <Environment preset> HDR from raw.githack.com), the
        // uncaught load error crashed hydration, and the page was replaced
        // by "This page couldn't load" ~2 s after rendering styled.
        // Customer apps keep whatever headers they set themselves.
        source: "/(.*)",
        has: [
          {
            type: "host",
            value:
              "^(syncbay\\.app|www\\.syncbay\\.app|cname\\.syncbay\\.app|localhost|127\\.0\\.0\\.1|.+\\.vercel\\.app|.+\\.amplifyapp\\.com|.+\\.amplify\\.app)$",
          },
        ],
        headers: securityHeaders,
      },
      {
        // Unhashed public/ brand assets were served max-age=0,
        // must-revalidate: every logo/og/icon view revalidated against
        // origin (Vercel Fast Origin Transfer). Cache a day in browsers,
        // a week at the CDN with stale-while-revalidate; a logo change
        // propagates within the SWR window or via a renamed file.
        source: "/:file(brand-.*|og-image\\.png|syncbay-avatar\\.png|apple-touch-icon\\.png|android-chrome-.*|favicon.*|site\\.webmanifest|button\\.svg|robots\\.txt|sitemap\\.xml)",
        has: [
          {
            type: "host",
            value:
              "^(syncbay\\.app|www\\.syncbay\\.app|cname\\.syncbay\\.app|localhost|127\\.0\\.0\\.1|.+\\.vercel\\.app|.+\\.amplifyapp\\.com|.+\\.amplify\\.app)$",
          },
        ],
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400" },
          { key: "CDN-Cache-Control", value: "public, s-maxage=604800, stale-while-revalidate=86400" },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  silent: true,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  telemetry: false,
  webpack: {
    // No build-time auto-instrumentation wrapping of server functions,
    // middleware or app-directory components. It is part of the
    // Sentry/Next webpack interaction behind the patchFetch build
    // failure above, and it buys nothing here: tracesSampleRate is 0.
    // Error capture is unchanged — Sentry.init + beforeSend scrubbing
    // (src/lib/sentry-scrub.ts), onRequestError in
    // src/instrumentation.ts, and manual captureException (e.g. the
    // guarded /api/internal/sentry-test endpoint) all still run.
    autoInstrumentServerFunctions: false,
    autoInstrumentMiddleware: false,
    autoInstrumentAppDirectory: false,
  },
});
