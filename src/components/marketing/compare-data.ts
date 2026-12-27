/**
 * Comparison data shared by /compare and /compare/[slug].
 * Competitor pricing/features were checked 25 December 2026 (see each
 * entry's source link) and can change; Syncbay figures come from /pricing.
 */

export type Mark = "yes" | "partial" | "no";

export const COMPARE_FEATURES = [
  "Git deploys",
  "Databases",
  "Workers",
  "Your own server",
  "No per-seat fees",
  "Spending caps",
  "Templates",
  "Custom domains + TLS",
] as const;

export type Feature = (typeof COMPARE_FEATURES)[number];

export interface Platform {
  name: string;
  slug: string;
  shortPrice: string;
  pricing: string;
  chooseThemIf: string;
  chooseSyncbayIf: string;
  source: string;
  sourceLabel: string;
  marks: Record<Feature, Mark>;
}

export const syncbayPlatform: Platform = {
  name: "Syncbay",
  slug: "syncbay",
  shortPrice: "Free $0 · Hobby $5/mo",
  pricing: "Free $0; Hobby $5/mo incl. $5 credits; Pro $15; Max $50; Team $100; Enterprise custom",
  chooseThemIf: "—",
  chooseSyncbayIf: "You want the whole stack in one dashboard — and your own runner later.",
  source: "/pricing",
  sourceLabel: "Syncbay pricing",
  marks: {
    "Git deploys": "yes",
    Databases: "yes",
    Workers: "yes",
    "Your own server": "yes",
    "No per-seat fees": "yes",
    "Spending caps": "yes",
    Templates: "yes",
    "Custom domains + TLS": "partial", // Pro and above
  },
};

export const competitors: Platform[] = [
  {
    name: "Railway",
    slug: "railway",
    shortPrice: "Hobby $5/mo",
    pricing: "Hobby $5/mo incl. $5 usage; Pro $20/workspace incl. $20",
    chooseThemIf: "You want the most polished full-stack DX today.",
    chooseSyncbayIf: "You want assisted bring-your-own-server setup and no per-seat fees within plan member limits.",
    source: "https://resilis.io/guides/railway-pricing/",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "yes",
      Workers: "yes",
      "Your own server": "no",
      "No per-seat fees": "partial",
      "Spending caps": "partial",
      Templates: "yes",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "Render",
    slug: "render",
    shortPrice: "$0 workspace + compute",
    pricing: "Hobby workspace $0 + compute; Pro $25 + compute; web from $7",
    chooseThemIf: "You want fixed-size services with simple pricing.",
    chooseSyncbayIf: "You want usage credits and a hard spending cap, not a fee per service.",
    source: "https://expresstech.io/render-pricing/",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "yes",
      Workers: "yes",
      "Your own server": "no",
      "No per-seat fees": "partial",
      "Spending caps": "partial",
      Templates: "partial",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "Fly.io",
    slug: "fly-io",
    shortPrice: "Machines from $2.19/mo",
    pricing: "Machines from $2.19/mo; egress from $0.02/GB in NA/EU",
    chooseThemIf: "You want global Machines and deep technical control.",
    chooseSyncbayIf: "You want a simpler dashboard with databases and templates built in.",
    source: "https://docs.fly.io/about/pricing",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "partial",
      Databases: "partial",
      Workers: "yes",
      "Your own server": "no",
      "No per-seat fees": "partial",
      "Spending caps": "partial",
      Templates: "no",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "Vercel",
    slug: "vercel",
    shortPrice: "Hobby $0 · Pro $20/seat",
    pricing: "Hobby $0 non-commercial; Pro $20/mo incl. 1 seat, extra seats $20",
    chooseThemIf: "You are shipping a Next.js frontend and want edge previews.",
    chooseSyncbayIf: "You need Docker services, workers and databases — without a per-seat tax.",
    source: "https://lizard.build/blog/vercel-pricing",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "partial",
      Workers: "partial",
      "Your own server": "no",
      "No per-seat fees": "no",
      "Spending caps": "partial",
      Templates: "yes",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "Coolify / Dokku",
    slug: "coolify-dokku",
    shortPrice: "Self-hosted free",
    pricing: "Self-hosted free; Coolify Cloud from $5/mo; Dokku Pro UI $849 one-time",
    chooseThemIf: "You want to own and operate the whole control plane yourself.",
    chooseSyncbayIf: "You want a managed control plane, but keep the bring-your-own-runner path.",
    source: "https://techloghub.com/compare/coolify-vs-dokku",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "yes",
      Workers: "yes",
      "Your own server": "yes",
      "No per-seat fees": "yes",
      "Spending caps": "no",
      Templates: "yes",
      "Custom domains + TLS": "partial",
    },
  },
  {
    name: "Heroku",
    slug: "heroku",
    shortPrice: "Eco $5/mo",
    pricing: "Eco $5 sleeping; Basic $7; Standard-1X $25; Postgres from $5",
    chooseThemIf: "You want mature dynos and a big add-on marketplace.",
    chooseSyncbayIf: "You want modern templates, usage caps and hybrid compute.",
    source: "https://ownkube.io/compare/heroku-pricing-explained",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "yes",
      Workers: "yes",
      "Your own server": "no",
      "No per-seat fees": "partial",
      "Spending caps": "no",
      Templates: "partial",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "DigitalOcean App Platform",
    slug: "digitalocean",
    shortPrice: "From $5/mo",
    pricing: "Containers from $5/512MB, $10–12/1GB, $25/2GB",
    chooseThemIf: "You already live in the DigitalOcean ecosystem.",
    chooseSyncbayIf: "You want template-first full-stack deploys, jobs and agency workspaces.",
    source: "https://docs.digitalocean.com/products/app-platform/details/pricing/",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "yes",
      Databases: "yes",
      Workers: "yes",
      "Your own server": "no",
      "No per-seat fees": "yes",
      "Spending caps": "partial",
      Templates: "partial",
      "Custom domains + TLS": "yes",
    },
  },
  {
    name: "Pakistan VPS / local hosting",
    slug: "pakistan-vps",
    shortPrice: "Rs1,700–3,600/mo",
    pricing: "Entry VPS roughly Rs1,700–3,600/mo; some plans require long prepay",
    chooseThemIf: "You want raw RAM per rupee and are happy running the server.",
    chooseSyncbayIf: "You want git deploys, previews, managed databases and TLS — no babysitting.",
    source: "https://hosticko.com/blog/vps-price-in-pakistan/",
    sourceLabel: "Source",
    marks: {
      "Git deploys": "no",
      Databases: "partial",
      Workers: "partial",
      "Your own server": "yes",
      "No per-seat fees": "yes",
      "Spending caps": "partial",
      Templates: "no",
      "Custom domains + TLS": "partial",
    },
  },
];


export function getCompetitor(slug: string): Platform | undefined {
  return competitors.find((c) => c.slug === slug);
}
