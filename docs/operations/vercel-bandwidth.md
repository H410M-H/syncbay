# Vercel Fast Origin Transfer

Alert 2027-01-01: free team at 90% of 10 GB Fast Origin Transfer.

## Audit (live, 2027-01-01)
- Control plane `/`: 175 KB HTML (27 KB gzip), ~500 KB gzip JS/CSS.
  `_next/static` already `immutable` + CDN HIT.
- `public/` brand assets (og-image 112 KB, avatar 43 KB, brand-icon 37 KB,
  brand-logo 31 KB) served `max-age=0, must-revalidate`, CDN MISS.
- Tenant traffic (executivemochi.pk, *.syncbay.app) proxies through the
  Vercel function to the runner. Tenant `_next/static` had
  `max-age=31536000, immutable` but **no `s-maxage`**, and every asset was
  `X-Vercel-Cache: MISS` — the CDN does not store function/rewrite
  responses on browser `max-age` alone, so every tenant byte re-fetched
  from origin. Tenant HTML stays `private, no-cache` by design
  (cache-poisoning guard in `src/proxy.ts`).
- Tarball deploy already uses presigned direct-to-R2 PUT; dashboard
  polling is small JSON. Neither is a GB-scale driver.

## Fix
- Tenant `_next/static`: add `s-maxage=31536000` + `CDN-Cache-Control`.
- Tenant image proxy 200s: `max-age=86400, s-maxage=604800` + SWR.
- Control-plane brand assets: `max-age=86400, s-maxage=604800` + SWR,
  host-scoped so tenant responses are untouched.

## Verify after deploy
Repeat-request a tenant `/_next/static/*` asset and `/brand-logo.png`;
expect `X-Vercel-Cache: HIT` and falling Fast Origin Transfer in
Vercel Usage. If tenant assets still MISS, the rewrite path bypasses CDN
storage and the next step is serving tenant static via Cloudflare/R2 or
direct runner ingress instead of the Vercel proxy.

## Hidden leaks patched next (audit 2027-01-01)
- Tenant `public/` files (images/icons/fonts/unhashed css/js) and
  `/_next/image`: served `max-age=0`, CDN MISS every view (668 KB hero
  image on executivemochi.pk). Proxy now fetch-throughs static extensions
  and applies shared-cache headers only to a verified 200 with no
  Set-Cookie and no request cookie/authorization/range; code assets get a
  shorter TTL than media/fonts.
- Control-plane `button.svg`, `robots.txt`, `sitemap.xml` missed the brand
  cache rule; added.
- `/api/status` s-maxage was stripped live and the status page fetched
  `no-store`, defeating the cache; CDN-Cache-Control added, client fetch
  fixed. `/api/github-stars` and `/api/v1/openapi.json` had no cache
  headers; added (failures stay no-store).
- `/api/geo/locate` returns the client IP and had only the default
  `public, max-age=0`; now explicit `private, no-store`.

## Anonymous public-HTML micro-cache (2027-01-02, 121% pause mitigation)
Tenant documents were the remaining FOT driver: `private, no-cache`, so
every view ran the Vercel function and proxied to the runner. The edge
proxy now fetch-throughs anonymous document GET/HEAD requests and applies
`public, max-age=0, s-maxage=120, stale-while-revalidate=600` (+ CDN /
Cloudflare-CDN variants) only to a verified upstream 200 `text/html` with
no `Set-Cookie` and no explicit `no-store`
(`src/lib/edge/html-microcache.ts`). Any cookie, authorization, RSC /
prefetch header, sensitive path (cart/checkout/admin/auth/account/api/…)
or credential query bypasses to the private path; non-cacheable upstream
responses are returned as-is with documents kept `private, no-cache`.
Trade-off accepted by H: anonymous storefront HTML may lag price/stock/
deploy changes by up to ~2 minutes (SWR may serve stale while one
revalidation runs). Verify: repeat anonymous `curl -sI
https://executivemochi.pk/` and `/shop` expect `s-maxage=120` then
`X-Vercel-Cache: HIT` / Cloudflare HIT; a request with any cookie must
stay `private, no-cache` and MISS/DYNAMIC.

## Fluid Active CPU (75% of 4h, 2027-01-02)
Drivers: tenant proxy middleware per request (proper fix = direct runner
ingress, PR #168/#169 merged, SSM deploy + DNS flip pending AWS sign-in),
per-minute cron tick heavy sweeps, 15s dashboard analytics polling (5 queries/tab).
Mitigations: polling 15s→60s; cron health/error/metrics/traffic every 5 min
(recovery/always-on/customer crons stay per-minute). Cache fixes stop growth;
they do not un-exceed a meter or cancel a pause. No Pro upgrade.
