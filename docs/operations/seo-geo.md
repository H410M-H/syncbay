# SEO + GEO

- Canonical entity: Syncbay (syncbay.app) is a hybrid PaaS by MSNS-DEV; not syncbay.io video review or the eBay sync app. Machine-readable summary: `/llms.txt`.
- Tenant/preview hosts (`*.syncbay.app`, except control-plane hosts) send `X-Robots-Tag: noindex, nofollow` from `src/proxy.ts`; claimed custom domains stay indexable. This addresses GSC duplicate/canonical/tenant-error indexing.
- `/auth/signin` is `noindex,follow` and out of the sitemap; OpenAPI stays discoverable via llms.txt/robots for agents, out of sitemap.
- Sitemap `lastModified` is a real content date, not daily `new Date()`.
- Robots explicitly allows GPTBot/ClaudeBot/PerplexityBot/Google-Extended/CCBot on marketing/docs/compare/llms.txt.
- Organization schema name is Syncbay (alternate Syncbay Technologies), parent MSNS-DEV, contact admin@syncbay.app.
- IndexNow: key file `public/c5daa3249de6d35f89c674f36cdd097b.txt` (public by design, hosted at site root) + `scripts/indexnow-submit.mjs`. After the key file is live in production, run `node scripts/indexnow-submit.mjs --submit` to ping Bing/DuckDuckGo/Yandex with the canonical marketing URLs; re-run after major content changes. Google does not use IndexNow.
- Bare-query baseline 2027-01-02 (live check, Pakistan): Google organic not in top 10 but lead entity in AI Overview citing www.syncbay.app; Bing #6 via /pricing (homepage outside top 10); DuckDuckGo #3 homepage. syncbay.io holds #1 on all three. General web search index already returns syncbay.app #1.
- Remaining ops: Search Console/Bing sitemap submission, weekly bare-query ranking check, entity/backlink signals. Bare `Syncbay` #1 vs syncbay.io is weeks–months of entity signals.
