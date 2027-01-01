# SEO + GEO

- Canonical entity: Syncbay (syncbay.app) is a hybrid PaaS by MSNS-DEV; not syncbay.io video review or the eBay sync app. Machine-readable summary: `/llms.txt`.
- Tenant/preview hosts (`*.syncbay.app`, except control-plane hosts) send `X-Robots-Tag: noindex, nofollow` from `src/proxy.ts`; claimed custom domains stay indexable. This addresses GSC duplicate/canonical/tenant-error indexing.
- `/auth/signin` is `noindex,follow` and out of the sitemap; OpenAPI stays discoverable via llms.txt/robots for agents, out of sitemap.
- Sitemap `lastModified` is a real content date, not daily `new Date()`.
- Robots explicitly allows GPTBot/ClaudeBot/PerplexityBot/Google-Extended/CCBot on marketing/docs/compare/llms.txt.
- Organization schema name is Syncbay (alternate Syncbay Technologies), parent MSNS-DEV, contact admin@syncbay.app.
- Remaining ops: Search Console/Bing sitemap submission + IndexNow, weekly bare-query ranking check. Bare `Syncbay` #1 vs syncbay.io is weeks–months of entity signals.
