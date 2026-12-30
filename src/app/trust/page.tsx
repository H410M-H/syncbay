import type { Metadata } from "next";
import Link from "next/link";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import { SecurityCompliance } from "@/components/marketing/security-compliance";
import { StatusBadge } from "@/components/marketing/status-badge";

export const metadata: Metadata = {
  title: "Trust Center",
  description:
    "How Syncbay protects your apps and data: security controls in the product today, the subprocessors we use, live platform status, legal documents and how to report abuse. No certifications we do not hold.",
  alternates: { canonical: "https://www.syncbay.app/trust" },
  openGraph: {
    type: "website",
    siteName: "Syncbay",
    title: "Syncbay Trust Center",
    description:
      "Security controls, subprocessors, live status and legal documents — stated plainly, with no invented certifications.",
    url: "https://www.syncbay.app/trust",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay Trust Center",
    description: "Security controls, subprocessors, live status and legal documents — stated plainly, with no invented certifications.",
  },
};

/** Mirrors the subprocessor list in the privacy policy (/privacy#subprocessors). */
const SUBPROCESSORS = [
  { name: "Polar Software, Inc. (polar.sh)", role: "Merchant of Record for checkout, payment processing, tax compliance, receipts and refunds." },
  { name: "Google LLC", role: "OAuth sign-in when you choose to continue with Google." },
  { name: "Vercel Inc.", role: "Hosting for the Syncbay control plane (dashboard and API) and DNS." },
  { name: "Amazon Web Services", role: "Platform data (Amazon RDS PostgreSQL), scheduled platform jobs and EC2 runner hosts." },
  { name: "Cloudflare, Inc.", role: "R2 object storage and tunnel connectivity where configured." },
  { name: "GitHub, Inc.", role: "OAuth authentication, repository cloning and push/PR webhook integration when you connect GitHub." },
  { name: "Resend", role: "Transactional email delivery for invitations, account verification and platform alerts." },
];

const LEGAL_LINKS = [
  { label: "Privacy Policy", href: "/privacy", note: "What data we collect, subprocessors, cookies and retention." },
  { label: "Terms of Service", href: "/terms", note: "The agreement for using Syncbay." },
  { label: "Acceptable Use", href: "/acceptable-use", note: "What may not run on Syncbay, and how abuse is handled." },
  { label: "Refund Policy", href: "/refunds", note: "How refunds and credits work." },
  { label: "Report Abuse", href: "/report-abuse", note: "Report a site or service hosted on Syncbay — no account required." },
];

const cardStyle: React.CSSProperties = {
  background: "rgba(15, 15, 30, 0.14)",
  border: "1px solid rgba(6, 182, 212, 0.25)",
  backdropFilter: "blur(16px)",
};

export default function TrustPage() {
  return (
    <>
      <LandingNav />
      <main id="main-content" className="relative z-10">
        <section className="mx-auto max-w-5xl px-4 pt-16 sm:px-6">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">Trust Center</p>
          <h1 className="mt-4 text-4xl font-black tracking-tight text-white sm:text-6xl">
            Security, stated <span className="text-cyan-400">plainly.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-base font-medium leading-relaxed text-slate-400">
            What Syncbay does to protect your apps and credentials today, who processes your data, and
            where to check live status. Syncbay does not currently hold SOC 2, ISO 27001 or similar
            certifications, and this page will not imply otherwise — when that changes, it will be
            listed here with the auditor and date.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <StatusBadge />
            <Link href="/status" className="text-sm font-bold text-cyan-400 underline">
              Live platform status →
            </Link>
            <Link href="/report-abuse" className="text-sm font-bold text-cyan-400 underline">
              Report abuse →
            </Link>
          </div>
        </section>

        {/* Security controls, shared with the landing page */}
        <SecurityCompliance />

        <section aria-labelledby="reliability-heading" className="mx-auto max-w-5xl px-4 pb-16 sm:px-6">
          <h2 id="reliability-heading" className="text-3xl font-black tracking-tight text-white">
            Reliability, measured
          </h2>
          <p className="mt-3 max-w-2xl text-sm font-medium leading-relaxed text-slate-400">
            Our <Link href="/status" className="font-bold text-cyan-400 underline">status page</Link>{" "}
            reports live measured checks — control plane, runner, app health probes, managed
            databases and their weekly backups, scheduled jobs, and the Vercel edge feed.
            A check we cannot run shows as Unknown, never green, and we publish no uptime
            percentage until probe history is recorded well enough to make it honest.
            Managed Postgres databases are backed up weekly to object storage, and a backup
            only counts as completed once the stored object is verified. Apps can run
            replicas with load balancing across the runner pool; today that pool is a single
            Syncbay-operated host, and we will say so plainly until a second host is live.
          </p>
        </section>

        <section aria-labelledby="subprocessors-heading" className="mx-auto max-w-5xl px-4 pb-16 sm:px-6">
          <h2 id="subprocessors-heading" className="text-3xl font-black tracking-tight text-white">
            Subprocessors
          </h2>
          <p className="mt-3 max-w-2xl text-sm font-medium leading-relaxed text-slate-400">
            The providers that process data to operate Syncbay, as listed in the{" "}
            <Link href="/privacy" className="font-bold text-cyan-400 underline">privacy policy</Link>.
            We never sell your personal data or Customer Content.
          </p>
          <div className="mt-8 overflow-x-auto rounded-3xl" style={cardStyle}>
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                  <th className="p-5 font-black text-white">Provider</th>
                  <th className="p-5 font-black text-white">What they do for Syncbay</th>
                </tr>
              </thead>
              <tbody>
                {SUBPROCESSORS.map((sp) => (
                  <tr key={sp.name} style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                    <td className="p-5 font-bold text-slate-200">{sp.name}</td>
                    <td className="p-5 font-medium text-slate-400">{sp.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="legal-heading" className="mx-auto max-w-5xl px-4 pb-24 sm:px-6">
          <h2 id="legal-heading" className="text-3xl font-black tracking-tight text-white">
            Legal &amp; reporting
          </h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {LEGAL_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="rounded-3xl p-6 transition-colors hover:border-cyan-400" style={cardStyle}>
                <span className="text-base font-black text-white">{link.label} →</span>
                <span className="mt-1 block text-sm font-medium text-slate-400">{link.note}</span>
              </Link>
            ))}
            <a
              href="mailto:support@syncbay.app?subject=Security%20question"
              className="rounded-3xl p-6 transition-colors hover:border-cyan-400"
              style={cardStyle}
            >
              <span className="text-base font-black text-white">Ask a security question →</span>
              <span className="mt-1 block text-sm font-medium text-slate-400">
                Email support@syncbay.app. Found a vulnerability? Please report it there first rather
                than disclosing it publicly.
              </span>
            </a>
          </div>
          <p className="mt-10 text-sm font-medium leading-relaxed text-slate-400">
            Data location, in brief: the control plane is hosted on Vercel in the United States
            (US East); platform data (Amazon RDS PostgreSQL), scheduled jobs and EC2 runner hosts run on AWS. The full statement is in the{" "}
            <Link href="/privacy" className="font-bold text-cyan-400 underline">privacy policy</Link>.
            Release history is on the <Link href="/changelog" className="font-bold text-cyan-400 underline">changelog</Link>.
          </p>
        </section>
      </main>
      <LandingFooter />
    </>
  );
}
