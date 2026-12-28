import type { Metadata } from "next";
import Link from "next/link";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import { CHANGELOG } from "@/components/marketing/changelog-data";
import { NewsletterForm } from "@/components/marketing/newsletter-form";

export const metadata: Metadata = {
  title: "Changelog",
  description:
    "What shipped in each Syncbay release, transcribed from the project roadmap in the public repository. Dates are as recorded there.",
  alternates: { canonical: "https://www.syncbay.app/changelog" },
  openGraph: {
    type: "website",
    siteName: "Syncbay",
    title: "Syncbay Changelog",
    description: "What shipped in each Syncbay release, from the public roadmap.",
    url: "https://www.syncbay.app/changelog",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay Changelog",
    description: "What shipped in each Syncbay release, from the public roadmap.",
  },
};

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function ChangelogPage() {
  return (
    <>
      <LandingNav />
      <main id="main-content" className="relative z-10 mx-auto max-w-4xl px-4 py-16 sm:px-6">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">Changelog</p>
        <h1 className="mt-4 text-4xl font-black tracking-tight text-white sm:text-6xl">
          What shipped, <span className="text-cyan-400">release by release.</span>
        </h1>
        <p className="mt-6 max-w-2xl text-base font-medium leading-relaxed text-slate-400">
          These entries are transcribed from{" "}
          <a
            href="https://github.com/H410M-H/syncbay/blob/main/ROADMAP.md"
            target="_blank"
            rel="noreferrer"
            className="font-bold text-cyan-400 underline"
          >
            ROADMAP.md in the public repository
          </a>
          . Dates are exactly as recorded there; where the roadmap records no date, the entry says so.
          For what is planned next, see the <Link href="/roadmap" className="font-bold text-cyan-400 underline">roadmap</Link>.
        </p>

        <ol className="mt-14 space-y-8">
          {CHANGELOG.map((entry) => (
            <li
              key={`${entry.version}-${entry.title}`}
              className="rounded-3xl p-6 sm:p-8"
              style={{
                background: "rgba(15, 15, 30, 0.14)",
                border: "1px solid rgba(6, 182, 212, 0.25)",
                backdropFilter: "blur(16px)",
              }}
            >
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2 className="text-2xl font-black text-white">{entry.version}</h2>
                <span className="text-sm font-bold text-cyan-300">{entry.title}</span>
                <time
                  dateTime={entry.date ?? undefined}
                  className="ml-auto text-xs font-mono font-bold uppercase tracking-wider text-slate-400"
                >
                  {entry.date ? formatDate(entry.date) : "Date not recorded in ROADMAP.md"}
                </time>
              </div>
              <ul className="mt-5 space-y-2.5">
                {entry.changes.map((change) => (
                  <li key={change} className="flex gap-3 text-sm font-medium leading-relaxed text-slate-300">
                    <span className="font-black text-emerald-400" aria-hidden="true">✓</span>
                    <span>{change}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>

        <div
          className="mt-12 rounded-3xl p-6 sm:p-8"
          style={{
            background: "rgba(15, 15, 30, 0.14)",
            border: "1px solid rgba(6, 182, 212, 0.25)",
            backdropFilter: "blur(16px)",
          }}
        >
          <h2 className="text-lg font-black text-white mb-2">
            Want updates by email?
          </h2>
          <p className="mb-4 text-sm font-medium leading-relaxed text-slate-400">
            Subscribe and we will email you when Syncbay ships something new —
            or watch the repository on GitHub.
          </p>
          <NewsletterForm source="changelog" />
        </div>
      </main>
      <LandingFooter />
    </>
  );
}
