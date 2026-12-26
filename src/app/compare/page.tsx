import type { Metadata } from "next";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import Image from "next/image";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Syncbay vs Railway, Render, Fly.io, Vercel and Coolify",
  description:
    "Syncbay compared with Railway, Render, Fly.io, Vercel, Coolify, Dokku, Heroku, DigitalOcean App Platform and Pakistan VPS hosting — decided in 30 seconds.",
};

type Mark = "yes" | "partial" | "no";

const features = [
  "Git deploys",
  "Databases",
  "Workers",
  "Your own server",
  "No per-seat fees",
  "Spending caps",
  "Templates",
  "Custom domains + TLS",
] as const;

type Feature = (typeof features)[number];

interface Platform {
  name: string;
  shortPrice: string;
  pricing: string;
  chooseThemIf: string;
  chooseSyncbayIf: string;
  source: string;
  sourceLabel: string;
  marks: Record<Feature, Mark>;
}

const syncbay: Platform = {
  name: "Syncbay",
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

const competitors: Platform[] = [
  {
    name: "Railway",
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

const platforms = [syncbay, ...competitors];

function MarkIcon({ mark }: { mark: Mark }) {
  if (mark === "yes") return <span className="text-base font-black text-emerald-400" aria-label="Yes">✓</span>;
  if (mark === "partial") return <span className="text-base font-black text-amber-400" aria-label="Partial">◐</span>;
  return <span className="text-base font-black text-zinc-600" aria-label="No">✕</span>;
}

export default function ComparePage() {
  return (
    <>
      <LandingNav />
      <main className="bg-black text-white">
      <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">Compare Syncbay</p>
        <h1 className="mt-4 text-4xl font-black tracking-tight sm:text-6xl">
          Syncbay vs the rest.
          <span className="block text-cyan-400">Decided in 30 seconds.</span>
        </h1>

        {/* Syncbay, out front — before any competitor */}
        <article className="mt-10 rounded-3xl border-2 border-cyan-400 bg-gradient-to-br from-cyan-950 via-zinc-950 to-black p-6 shadow-[0_0_60px_rgba(34,211,238,0.25)] sm:p-8">
          <div className="flex flex-wrap items-center gap-4">
            <Image src="/brand-icon-tight.png" alt="Syncbay" width={56} height={56} className="rounded-2xl" />
            <div>
              <h2 className="text-3xl font-black">Syncbay</h2>
              <p className="font-bold text-cyan-300">Managed deploys today. Your own runner tomorrow.</p>
            </div>
            <span className="ml-auto rounded-full bg-cyan-400 px-3 py-1 text-xs font-black uppercase tracking-wide text-black">
              You are here
            </span>
          </div>

          <div className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              ["$0", "to start"],
              ["$5/mo", "Hobby, incl. $5 credits"],
              ["0", "per-seat fees"],
              ["1", "dashboard: app + DB + worker"],
            ].map(([big, small]) => (
              <div key={small} className="rounded-2xl bg-black/50 p-4">
                <p className="text-3xl font-black text-cyan-300 sm:text-4xl">{big}</p>
                <p className="mt-1 text-sm font-bold text-zinc-300">{small}</p>
              </div>
            ))}
          </div>

          <ul className="mt-8 grid gap-3 text-base font-bold sm:grid-cols-2">
            <li><span className="text-emerald-400">✓</span> One-click databases — no external provider to wire up</li>
            <li><span className="text-emerald-400">✓</span> Workers and jobs next to your app</li>
            <li><span className="text-emerald-400">✓</span> Bring your own Linux runner with assisted setup when costs matter</li>
            <li><span className="text-emerald-400">✓</span> Spending caps — services pause at 100%</li>
            <li><span className="text-emerald-400">✓</span> Invite members within your plan limit, no per-seat fee</li>
            <li><span className="text-amber-400">◐</span> Pakistan-first: PKR/local payments on the roadmap</li>
          </ul>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/auth/signin" className="rounded-xl bg-cyan-400 px-5 py-3 text-sm font-extrabold text-black">
              Start deploying
            </Link>
            <Link href="/pricing" className="rounded-xl border border-zinc-600 px-5 py-3 text-sm font-bold">
              See Syncbay pricing
            </Link>
            <Link href="/templates" className="rounded-xl border border-zinc-600 px-5 py-3 text-sm font-bold">
              Browse templates
            </Link>
          </div>
        </article>

        {/* 30-second verdicts */}
        <h2 className="mt-14 text-2xl font-black sm:text-3xl">The short version</h2>
        <p className="mt-2 font-bold text-zinc-400">One line each. No essay.</p>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {competitors.map((item) => (
            <article key={item.name} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-lg font-black">{item.name}</h3>
                <span className="text-sm font-extrabold text-zinc-400">{item.shortPrice}</span>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                <strong className="text-white">Choose {item.name} if</strong> {item.chooseThemIf.replace(/^You /, "you ")}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-cyan-200">
                <strong className="text-cyan-300">Choose Syncbay if</strong> {item.chooseSyncbayIf.replace(/^You /, "you ")}
              </p>
            </article>
          ))}
        </div>

        {/* Feature matrix — Syncbay first, highlighted */}
        <h2 className="mt-14 text-2xl font-black sm:text-3xl">Feature check</h2>
        <p className="mt-2 font-bold text-zinc-400">
          <span className="text-emerald-400">✓ yes</span> · <span className="text-amber-400">◐ partial / add-on / higher plan / self-managed</span> ·{" "}
          <span className="text-zinc-500">✕ no</span>
        </p>
        <div className="mt-6 overflow-x-auto rounded-2xl border border-zinc-800">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-zinc-950 text-zinc-300">
              <tr>
                <th className="sticky left-0 bg-zinc-950 p-4">Platform</th>
                {features.map((feature) => (
                  <th key={feature} className="p-4 text-center">{feature}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {platforms.map((item) => {
                const isSyncbay = item.name === "Syncbay";
                return (
                  <tr
                    key={item.name}
                    className={
                      isSyncbay
                        ? "border-t-2 border-cyan-400 bg-cyan-950/60 align-middle"
                        : "border-t border-zinc-800 align-middle"
                    }
                  >
                    <th
                      scope="row"
                      className={`sticky left-0 p-4 ${isSyncbay ? "bg-cyan-950 text-lg font-black text-cyan-200" : "bg-black font-bold"}`}
                    >
                      {item.name}
                      <span className="block text-xs font-bold text-zinc-400">{item.shortPrice}</span>
                    </th>
                    {features.map((feature) => (
                      <td key={feature} className="p-4 text-center">
                        <MarkIcon mark={item.marks[feature]} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs font-bold text-zinc-500">
          Syncbay custom domains + TLS are on Pro and above. Competitor features checked 25 December 2026 and can change.
        </p>

        {/* Migration in 3 steps */}
        <section className="mt-14 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-8">
          <h2 className="text-2xl font-black sm:text-3xl">Moving to Syncbay takes 3 steps</h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              ["1", "Connect your GitHub repo", "Pick the repo. Pushes deploy automatically."],
              ["2", "Copy your env vars", "Paste them in. Add a database in one click."],
              ["3", "Deploy + add your domain", "TLS is handled for you. Done."],
            ].map(([step, title, body]) => (
              <li key={step} className="rounded-2xl bg-black p-5">
                <p className="text-4xl font-black text-cyan-400">{step}</p>
                <p className="mt-3 text-lg font-black">{title}</p>
                <p className="mt-1 text-sm font-bold text-zinc-400">{body}</p>
              </li>
            ))}
          </ol>
          <Link
            href="/auth/signin"
            className="mt-6 inline-block rounded-xl bg-cyan-400 px-5 py-3 text-sm font-extrabold text-black"
          >
            Start deploying
          </Link>
        </section>

        {/* Detailed, sourced pricing — below the fold, on demand */}
        <details className="mt-12 rounded-2xl border border-zinc-800 bg-zinc-950">
          <summary className="cursor-pointer p-5 text-base font-black">
            Full pricing details and sources
            <span className="ml-2 text-sm font-bold text-zinc-400">(checked 25 December 2026)</span>
          </summary>
          <div className="overflow-x-auto border-t border-zinc-800">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="text-zinc-300">
                <tr>
                  <th className="p-4">Platform</th>
                  <th className="p-4">Published entry pricing</th>
                  <th className="p-4">Best for</th>
                  <th className="p-4">Source</th>
                </tr>
              </thead>
              <tbody>
                {platforms.map((item) => {
                  const isSyncbay = item.name === "Syncbay";
                  return (
                    <tr
                      key={item.name}
                      className={isSyncbay ? "border-t-2 border-cyan-400 bg-cyan-950/60 align-top" : "border-t border-zinc-800 align-top"}
                    >
                      <td className={`p-4 ${isSyncbay ? "font-black text-cyan-200" : "font-bold"}`}>{item.name}</td>
                      <td className="p-4 text-zinc-300">{item.pricing}</td>
                      <td className="p-4 text-zinc-300">{isSyncbay ? item.chooseSyncbayIf : item.chooseThemIf}</td>
                      <td className="p-4">
                        {isSyncbay ? (
                          <Link className="font-bold text-cyan-400 underline" href={item.source}>
                            {item.sourceLabel}
                          </Link>
                        ) : (
                          <a className="font-bold text-cyan-400 underline" href={item.source} target="_blank" rel="noreferrer">
                            {item.sourceLabel}
                          </a>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>

        <p className="mt-10 text-xs leading-relaxed text-zinc-500">
          Honest note: Syncbay is not the cheapest option for every workload, and we will not claim a percentage saving
          we cannot prove. Compare the full stack — compute, memory, egress, databases, seats, support and your own
          operations time — using the pricing calculator.
        </p>
      </section>
      </main>
      <LandingFooter />
    </>
  );
}
