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
