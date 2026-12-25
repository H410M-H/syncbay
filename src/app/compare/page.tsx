import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Syncbay vs Railway, Render, Fly.io, Vercel and Coolify",
  description:
    "Compare Syncbay with Railway, Render, Fly.io, Vercel, Coolify, Dokku, Heroku, DigitalOcean App Platform and Pakistan VPS hosting.",
};

const competitors = [
  {
    name: "Railway",
    pricing: "Hobby $5/mo incl. $5 usage; Pro $20/workspace incl. $20",
    bestFor: "Polished full-stack DX and templates",
    syncbayEdge: "Bring your own runner, no per-seat fees, Pakistan-first roadmap",
    source: "https://resilis.io/guides/railway-pricing/",
  },
  {
    name: "Render",
    pricing: "Hobby workspace $0 + compute; Pro $25 + compute; web from $7",
    bestFor: "Fixed-size web services, Postgres and Redis",
    syncbayEdge: "Usage credits and spending caps without a workspace-plus-every-service stack",
    source: "https://expresstech.io/render-pricing/",
  },
  {
    name: "Fly.io",
    pricing: "Machines from $2.19/mo; egress from $0.02/GB in NA/EU",
    bestFor: "Global Machines and technical control",
    syncbayEdge: "Simpler dashboard, templates, databases and team workflow",
    source: "https://docs.fly.io/about/pricing",
  },
  {
    name: "Vercel",
    pricing: "Hobby $0 non-commercial; Pro $20/mo incl. 1 seat, extra seats $20",
    bestFor: "Next.js frontend, previews and edge delivery",
    syncbayEdge: "Docker services, workers, databases and no per-seat deploy tax",
    source: "https://lizard.build/blog/vercel-pricing",
  },
  {
    name: "Coolify / Dokku",
    pricing: "Self-hosted free; Coolify Cloud from $5/mo; Dokku Pro UI $849 one-time",
    bestFor: "Owning your server and control plane",
    syncbayEdge: "Managed control plane and support while keeping a BYO-runner path",
    source: "https://techloghub.com/compare/coolify-vs-dokku",
  },
  {
    name: "Heroku",
    pricing: "Eco $5 sleeping; Basic $7; Standard-1X $25; Postgres from $5",
    bestFor: "Mature dynos and add-ons",
    syncbayEdge: "Modern templates, usage caps, hybrid compute and team access included",
    source: "https://ownkube.io/compare/heroku-pricing-explained",
  },
  {
    name: "DigitalOcean App Platform",
    pricing: "Containers from $5/512MB, $10–12/1GB, $25/2GB",
    bestFor: "Predictable containers in the DigitalOcean ecosystem",
    syncbayEdge: "Template-first full-stack deploys, databases, jobs and agency workspaces",
    source: "https://docs.digitalocean.com/products/app-platform/details/pricing/",
  },
  {
    name: "Pakistan VPS / local hosting",
    pricing: "Entry VPS roughly Rs1,700–3,600/mo; some plans require long prepay",
    bestFor: "Raw RAM per rupee and cPanel familiarity",
    syncbayEdge: "Git deploys, previews, managed databases, TLS, caps and no server babysitting",
    source: "https://hosticko.com/blog/vps-price-in-pakistan/",
  },
];

export default function ComparePage() {
  return (
    <main className="min-h-screen bg-black text-white">
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">Compare Syncbay</p>
        <h1 className="mt-4 text-4xl font-black tracking-tight sm:text-6xl">
          Managed deploys today. Your own runner tomorrow.
        </h1>
        <p className="mt-6 max-w-3xl text-base leading-relaxed text-zinc-400">
          Syncbay is built for full-stack teams that want template-first deployment, databases, workers,
          spending caps and no per-seat fees—without giving up the option to bring their own Linux server.
          Competitor prices below were checked on 25 December 2026 and can change.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/auth/signin" className="rounded-xl bg-cyan-400 px-5 py-3 text-sm font-extrabold text-black">
            Start deploying
          </Link>
          <Link href="/pricing" className="rounded-xl border border-zinc-700 px-5 py-3 text-sm font-bold">
            See Syncbay pricing
          </Link>
          <Link href="/templates" className="rounded-xl border border-zinc-700 px-5 py-3 text-sm font-bold">
            Browse templates
          </Link>
        </div>

        <div className="mt-12 overflow-x-auto rounded-2xl border border-zinc-800">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="bg-zinc-950 text-zinc-300">
              <tr>
                <th className="p-4">Platform</th>
                <th className="p-4">Published entry pricing</th>
                <th className="p-4">Best for</th>
                <th className="p-4">Why teams try Syncbay</th>
                <th className="p-4">Source</th>
              </tr>
            </thead>
            <tbody>
              {competitors.map((item) => (
                <tr key={item.name} className="border-t border-zinc-800 align-top">
                  <td className="p-4 font-bold">{item.name}</td>
                  <td className="p-4 text-zinc-300">{item.pricing}</td>
                  <td className="p-4 text-zinc-300">{item.bestFor}</td>
                  <td className="p-4 text-cyan-200">{item.syncbayEdge}</td>
                  <td className="p-4">
                    <a className="text-cyan-400 underline" href={item.source} target="_blank" rel="noreferrer">
                      Source
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <section className="mt-12 grid gap-6 md:grid-cols-3">
          {[
            ["No per-seat tax", "Invite developers, clients and reviewers without buying a deploy seat for each person."],
            ["Hybrid compute", "Start on Syncbay runners, then connect your own Linux host when unit economics matter."],
            ["Predictable caps", "Prepaid credits, usage visibility and spending caps help avoid surprise bills."],
          ].map(([title, body]) => (
            <article key={title} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
              <h2 className="text-lg font-black">{title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">{body}</p>
            </article>
          ))}
        </section>

        <p className="mt-10 text-xs leading-relaxed text-zinc-500">
          Honest note: Syncbay is not the cheapest option for every workload. Always compare the full stack—compute,
          memory, egress, databases, seats, support and your own operations time—using the pricing calculator.
        </p>
      </section>
    </main>
  );
}
