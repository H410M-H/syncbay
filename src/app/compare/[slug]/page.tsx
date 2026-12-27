import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import {
  COMPARE_FEATURES,
  competitors,
  getCompetitor,
  syncbayPlatform,
  type Mark,
} from "@/components/marketing/compare-data";

export function generateStaticParams() {
  return competitors.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const competitor = getCompetitor(slug);
  if (!competitor) return { title: "Compare" };
  return {
    title: `Syncbay vs ${competitor.name}`,
    description: `Syncbay compared with ${competitor.name}: published entry pricing, a feature check, and honest guidance on when to choose each. Competitor details checked 25 December 2026.`,
    alternates: { canonical: `https://www.syncbay.app/compare/${competitor.slug}` },
    openGraph: {
      type: "website",
      siteName: "Syncbay",
      title: `Syncbay vs ${competitor.name}`,
      description: `Pricing and feature check: Syncbay vs ${competitor.name}, with sources.`,
      url: `https://www.syncbay.app/compare/${competitor.slug}`,
    },
    twitter: {
      card: "summary_large_image",
      title: `Syncbay vs ${competitor.name}`,
      description: `Pricing and feature check: Syncbay vs ${competitor.name}, with sources.`,
    },
  };
}

function MarkIcon({ mark }: { mark: Mark }) {
  if (mark === "yes") return <span className="text-base font-black text-emerald-400" aria-label="Yes">✓</span>;
  if (mark === "partial") return <span className="text-base font-black text-amber-400" aria-label="Partial">◐</span>;
  return <span className="text-base font-black text-zinc-600" aria-label="No">✕</span>;
}

const cardStyle: React.CSSProperties = {
  background: "rgba(15, 15, 30, 0.14)",
  border: "1px solid rgba(6, 182, 212, 0.25)",
  backdropFilter: "blur(16px)",
};

export default async function CompareCompetitorPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const competitor = getCompetitor(slug);
  if (!competitor) notFound();

  const others = competitors.filter((c) => c.slug !== competitor.slug);

  return (
    <>
      <LandingNav />
      <main id="main-content" className="relative z-10 mx-auto max-w-5xl px-4 py-16 sm:px-6">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">
          <Link href="/compare" className="underline">Compare Syncbay</Link>
        </p>
        <h1 className="mt-4 text-4xl font-black tracking-tight text-white sm:text-6xl">
          Syncbay vs <span className="text-cyan-400">{competitor.name}</span>
        </h1>
        <p className="mt-6 max-w-2xl text-base font-medium leading-relaxed text-slate-400">
          Published entry pricing and a feature check for both platforms. {competitor.name} details were
          checked on 25 December 2026 and can change — the source is linked below. Syncbay figures come
          from our <Link href="/pricing" className="font-bold text-cyan-400 underline">pricing page</Link>.
        </p>

        <div className="mt-12 grid gap-6 md:grid-cols-2">
          <article className="rounded-3xl p-6 sm:p-8" style={{ ...cardStyle, border: "2px solid rgba(6,182,212,0.6)" }}>
            <h2 className="text-2xl font-black text-white">Syncbay</h2>
            <p className="mt-1 text-sm font-bold text-cyan-300">{syncbayPlatform.shortPrice}</p>
            <p className="mt-4 text-sm font-medium leading-relaxed text-slate-300">{syncbayPlatform.pricing}</p>
            <p className="mt-4 text-sm leading-relaxed text-cyan-200">
              <strong className="text-cyan-300">Choose Syncbay if</strong>{" "}
              {competitor.chooseSyncbayIf.replace(/^You /, "you ")}
            </p>
            <Link href="/auth/signin" className="mt-6 inline-block rounded-xl bg-cyan-400 px-5 py-3 text-sm font-extrabold text-black">
              Start deploying
            </Link>
          </article>

          <article className="rounded-3xl p-6 sm:p-8" style={cardStyle}>
            <h2 className="text-2xl font-black text-white">{competitor.name}</h2>
            <p className="mt-1 text-sm font-bold text-slate-400">{competitor.shortPrice}</p>
            <p className="mt-4 text-sm font-medium leading-relaxed text-slate-300">{competitor.pricing}</p>
            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              <strong className="text-white">Choose {competitor.name} if</strong>{" "}
              {competitor.chooseThemIf.replace(/^You /, "you ")}
            </p>
            <a
              href={competitor.source}
              target="_blank"
              rel="noreferrer"
              className="mt-6 inline-block text-sm font-bold text-cyan-400 underline"
            >
              Pricing source (checked 25 December 2026) ↗
            </a>
          </article>
        </div>

        <h2 className="mt-14 text-2xl font-black text-white sm:text-3xl">Feature check</h2>
        <p className="mt-2 text-sm font-bold text-zinc-400">
          <span className="text-emerald-400">✓ yes</span> ·{" "}
          <span className="text-amber-400">◐ partial / add-on / higher plan / self-managed</span> ·{" "}
          <span className="text-zinc-500">✕ no</span>
        </p>
        <div className="mt-6 overflow-x-auto rounded-3xl" style={cardStyle}>
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <th className="p-5 font-black text-white">Feature</th>
                <th className="p-5 text-center font-black text-cyan-300">Syncbay</th>
                <th className="p-5 text-center font-black text-white">{competitor.name}</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE_FEATURES.map((feature) => (
                <tr key={feature} style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                  <th scope="row" className="p-5 font-bold text-slate-200">{feature}</th>
                  <td className="p-5 text-center"><MarkIcon mark={syncbayPlatform.marks[feature]} /></td>
                  <td className="p-5 text-center"><MarkIcon mark={competitor.marks[feature]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs font-bold text-zinc-500">
          Syncbay custom domains + TLS are on Pro and above. “Your own server” on Syncbay is assisted
          setup today, not self-serve yet.
        </p>

        <section className="mt-14 rounded-3xl p-6 sm:p-8" style={cardStyle}>
          <h2 className="text-2xl font-black text-white">Moving to Syncbay takes 3 steps</h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              ["1", "Connect your GitHub repo", "Pick the repo. Pushes deploy automatically."],
              ["2", "Copy your env vars", "Paste them in. Add a database in one click."],
              ["3", "Deploy + add your domain", "TLS is handled for you. Done."],
            ].map(([step, title, body]) => (
              <li key={step} className="rounded-2xl p-5" style={{ background: "rgba(8,8,20,0.14)" }}>
                <p className="text-4xl font-black text-cyan-400">{step}</p>
                <p className="mt-3 text-lg font-black text-white">{title}</p>
                <p className="mt-1 text-sm font-bold text-zinc-400">{body}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 text-xs leading-relaxed text-zinc-500">
            Honest note: Syncbay is not the cheapest option for every workload, and we will not claim a
            percentage saving we cannot prove. Compare the full stack — compute, memory, egress,
            databases, seats, support and your own operations time — using the pricing calculator.
          </p>
        </section>

        <nav aria-label="Other comparisons" className="mt-12">
          <h2 className="text-lg font-black text-white">Compare Syncbay with</h2>
          <ul className="mt-4 flex flex-wrap gap-3">
            {others.map((other) => (
              <li key={other.slug}>
                <Link
                  href={`/compare/${other.slug}`}
                  className="inline-block rounded-full px-4 py-2 text-sm font-bold text-slate-200 transition-colors hover:text-white"
                  style={{ background: "rgba(15,15,30,0.14)", border: "1px solid rgba(255,255,255,0.18)" }}
                >
                  {other.name}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </main>
      <LandingFooter />
    </>
  );
}
