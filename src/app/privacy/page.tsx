import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How Syncbay collects, uses, stores, and protects personal and operational data across our hybrid-compute PaaS platform.",
  alternates: {
    canonical: "https://www.syncbay.app/privacy",
  },
};

const SECTIONS: LegalSection[] = [
  {
    id: "overview",
    title: "Overview",
    body: (
      <>
        <p>
          This Privacy Policy explains how <strong>Syncbay</strong> (operated by{" "}
          <strong>MSNS-DEV</strong> at <strong>syncbay.app</strong>) collects, uses,
          discloses, and safeguards information when you visit our website, sign in to the
          Syncbay console, deploy applications, subscribe to a plan, or purchase prepaid compute credits.
        </p>
      </>
    ),
  },
  {
    id: "data-collected",
    title: "Information We Collect",
    body: (
      <>
        <ul>
          <li>
            <strong>Account &amp; Profile Information:</strong> Name, email address,
            authentication provider identifiers (such as your GitHub or Google user ID and username, and the name and email address those providers share with us when you sign in), and
            workspace membership roles.
          </li>
          <li>
            <strong>Repository &amp; Deployment Metadata:</strong> Connected GitHub
            repository identifiers, branch names, commit hashes, build logs, container
            configuration, environment variables, and custom
            domain settings.
          </li>
          <li>
            <strong>Billing &amp; Transaction Records:</strong> Subscription plan and
            status, credit pack purchase history, Polar order and customer IDs, Stripe
            customer, subscription and invoice IDs, card brand and last four digits for
            cards saved with Stripe, workspace credit balances, spending caps, and metered
            resource usage (CPU, memory, egress).{" "}
            <strong>
              We do not collect or store your full payment card number or bank details
            </strong>
            —payment credentials are processed directly by Stripe (subscriptions, saved
            cards, and usage invoices) and by Polar (Polar Software, Inc.) as Merchant of
            Record for prepaid credit packs.
          </li>
          <li>
            <strong>Operational &amp; Security Logs:</strong> IP addresses, request headers
            used for edge routing, WAF/rate-limiting telemetry, workspace audit logs, and
            abuse report submissions.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "how-we-use",
    title: "How We Use Information",
    body: (
      <>
        <p>We use the information we collect to:</p>
        <ul>
          <li>Provision, build, deploy, route, and monitor your applications and databases.</li>
          <li>
            Authenticate users, enforce workspace RBAC permissions, and protect against
            abuse, DDoS attacks, and unauthorized access.
          </li>
          <li>
            Meter resource usage, apply credits and invoice usage, credit purchased compute packs via Polar webhooks, and
            send transactional alerts (such as deployment notifications, billing receipts,
            and security notices).
          </li>
          <li>
            Diagnose platform issues, improve reliability, and comply with applicable legal
            obligations.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "subprocessors",
    title: "Infrastructure & Third-Party Service Providers",
    body: (
      <>
        <p>
          We share data only with trusted infrastructure and service providers strictly as
          needed to operate Syncbay:
        </p>
        <ul>
          <li>
            <strong>Polar Software, Inc. (polar.sh):</strong> Merchant of Record for
            checkout, payment processing, tax compliance, receipts, and refunds. See{" "}
            <a href="https://polar.sh/legal/privacy" target="_blank" rel="noreferrer">
              Polar&apos;s Privacy Policy
            </a>
            .
          </li>
          <li>
            <strong>Stripe, Inc.:</strong> Subscription billing, saved payment cards,
            monthly usage invoices, and payment processing. See{" "}
            <a href="https://stripe.com/privacy" target="_blank" rel="noreferrer">
              Stripe&apos;s Privacy Policy
            </a>
            .
          </li>
          <li>
            <strong>Google LLC:</strong> OAuth sign-in when you choose to continue with
            Google. We receive your name, email address, and Google account identifier.
            See{" "}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
              Google&apos;s Privacy Policy
            </a>
            .
          </li>
          <li>
            <strong>Vercel Inc.:</strong> Hosting for the Syncbay control plane (dashboard and API).
          </li>
          <li>
            <strong>Amazon Web Services:</strong> Managed infrastructure for platform data, scheduled jobs and runner hosts, including Aurora Serverless v2, EventBridge Scheduler and AWS Lambda.
          </li>
          <li>
            <strong>Cloudflare, Inc.:</strong> DNS, TLS termination, WAF, Cloudflare
            Tunnels, and Cloudflare R2 object storage.
          </li>
          <li>
            <strong>GitHub, Inc.:</strong> OAuth authentication, repository cloning, and
            push/PR webhook integration when you connect GitHub.
          </li>
          <li>
            <strong>Resend:</strong> Transactional email delivery for workspace invitations,
            account verification, and platform alerts.
          </li>
        </ul>
        <p>
          We never sell your personal data or Customer Content to third parties. We will
          update this list when we add a new provider that processes personal data. Where
          we process personal data contained in your applications or databases, we act as
          your processor and process it only to provide the Services; you are responsible
          for the lawfulness of that data and for your own privacy notices to your end
          users.
        </p>
      </>
    ),
  },
  {
    id: "cookies",
    title: "Cookies & Local Storage",
    body: (
      <>
        <p>
          Syncbay uses strictly necessary session cookies (via NextAuth) to keep you signed
          in, protect against CSRF attacks, and remember workspace selection. We do not use
          third-party cross-site advertising trackers.
        </p>
      </>
    ),
  },
  {
    id: "where-data-is-processed",
    title: "Where Data Is Processed",
    body: (
      <>
        <p>
          The Syncbay control plane is hosted on Vercel in the United States (US East).
          Platform data, scheduled jobs, and runner hosts run on Amazon Web Services, and
          traffic to your services passes through Cloudflare&apos;s global network. If you
          are in the EU/EEA, UK, or another region with data-transfer rules, your data may
          be transferred to and processed in these locations in accordance with applicable
          law and our providers&apos; transfer safeguards.
        </p>
      </>
    ),
  },
  {
    id: "security-and-retention",
    title: "Security & Data Retention",
    body: (
      <>
        <p>
          We protect data in transit using TLS and authenticate control-plane-to-runner
          traffic with HMAC-SHA256 signed requests and single-use nonces. Secret values
          are masked in the console and logs. Access to customer data by our staff is
          limited to operating, securing, and supporting the platform, and staff actions
          in our admin console are audit logged.
        </p>
        <p>
          We keep data only as long as needed: deployment and platform logs for
          approximately 30 days; resource metric and traffic samples for approximately
          35 days; account, workspace, and billing records while your account is active
          and afterwards as needed for accounting, dispute resolution, and abuse
          prevention. Automated database backups are stored in Cloudflare R2; no backup
          retention period is guaranteed. When you delete a project, its services are
          stopped and the project is removed from your dashboard; associated records and
          Customer Content are permanently deleted after a reasonable period. To request
          account deletion, email{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a>.
        </p>
      </>
    ),
  },
  {
    id: "your-rights",
    title: "Your Privacy Rights",
    body: (
      <>
        <p>
          Depending on your location (including the EU/EEA, UK, and US states with privacy
          laws), you may have the right to access, correct, export, or delete your personal
          data, or object to certain processing activities. To exercise these rights or
          request account deletion, email{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> or{" "}
          <a href="mailto:admin@syncbay.app">admin@syncbay.app</a>. We respond to verified
          requests within 30 days.
        </p>
      </>
    ),
  },
  {
    id: "children",
    title: "Children's Privacy",
    body: (
      <>
        <p>
          Syncbay is a developer infrastructure service and is not directed to individuals
          under 13 years of age (or 16 where required by local law). We do not knowingly
          collect personal data from children. If you believe a child has provided us
          personal data, please contact{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> so we can delete it.
        </p>
      </>
    ),
  },
  {
    id: "updates-and-contact",
    title: "Changes & Contact",
    body: (
      <>
        <p>
          We may update this Privacy Policy periodically and will revise the &ldquo;Last
          updated&rdquo; date above when changes take effect. For privacy questions or data
          requests, contact{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> or{" "}
          <a href="mailto:admin@syncbay.app">admin@syncbay.app</a>. See also our{" "}
          <Link href="/terms">Terms of Service</Link> and{" "}
          <Link href="/refunds">Refund Policy</Link>.
        </p>
      </>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalDocument
      activePath="/privacy"
      eyebrow="Legal · Privacy"
      title="Privacy Policy"
      summary="How Syncbay collects, processes, and safeguards your account, deployment, and billing metadata, including how Stripe and Polar handle payment information."
      lastUpdated="December 26, 2026"
      sections={SECTIONS}
    />
  );
}
