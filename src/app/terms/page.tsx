import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Terms of Service governing your use of the Syncbay hybrid-compute PaaS platform, managed databases, and prepaid compute credit packs.",
  alternates: {
    canonical: "https://www.syncbay.app/terms",
  },
};

const SECTIONS: LegalSection[] = [
  {
    id: "agreement",
    title: "Agreement to Terms",
    body: (
      <>
        <p>
          These Terms of Service (&ldquo;Terms&rdquo;) govern your access to and use of{" "}
          <strong>Syncbay</strong> (accessible at <strong>syncbay.app</strong> and{" "}
          <strong>www.syncbay.app</strong>), including its web console, APIs, CLI, runner
          daemon, edge routing, and managed database services (collectively, the
          &ldquo;Services&rdquo;). Syncbay is operated by <strong>MSNS-DEV</strong>{" "}
          (&ldquo;Syncbay&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;, or &ldquo;our&rdquo;).
        </p>
        <p>
          By creating an account, deploying a workload, or purchasing compute credits, you
          agree to be bound by these Terms, our{" "}
          <Link href="/privacy">Privacy Policy</Link>, our{" "}
          <Link href="/refunds">Refund Policy</Link>, and our{" "}
          <Link href="/acceptable-use">Acceptable Use Policy</Link>. If you use Syncbay on
          behalf of an organization, you represent that you have authority to bind that
          organization to these Terms.
        </p>
      </>
    ),
  },
  {
    id: "accounts",
    title: "Accounts, Workspaces & Security",
    body: (
      <>
        <p>
          You must provide accurate account information and be at least 18 years old (or the
          age of majority in your jurisdiction) to purchase compute credits or administer a
          workspace. You are responsible for maintaining the confidentiality of your login
          credentials, OAuth connections, API tokens, and environment secrets.
        </p>
        <p>
          Workspace owners and administrators control team membership, role permissions,
          spending caps, and billing actions within their workspace. You must notify us
          promptly at <a href="mailto:support@syncbay.app">support@syncbay.app</a> if you
          suspect unauthorized access to your account or workspace.
        </p>
      </>
    ),
  },
  {
    id: "services",
    title: "Platform Services & Hybrid Compute",
    body: (
      <>
        <p>
          Syncbay provides a hybrid Platform-as-a-Service (PaaS) enabling you to build and
          deploy containerized web services from GitHub repositories (via Dockerfile or
          Nixpacks), run pull-request preview environments, provision managed PostgreSQL,
          Redis/Valkey, and MySQL instances, attach persistent volumes or Cloudflare R2
          object storage, configure custom domains with TLS, and access an in-browser web
          shell and SQL Query Studio.
        </p>
        <p>
          Workloads may execute on Syncbay-operated runner hosts or on self-hosted servers
          you connect via the Syncbay runner daemon (&ldquo;Bring Your Own Server&rdquo;).
          When you connect your own hardware, you remain responsible for the underlying host
          OS, physical security, and network connectivity.
        </p>
      </>
    ),
  },
  {
    id: "billing",
    title: "Billing, Prepaid Credits & Merchant of Record",
    body: (
      <>
        <p>
          Syncbay meters platform resource consumption—including active CPU seconds, memory
          GiB-hours, and network egress—according to our published{" "}
          <Link href="/pricing">Usage Pricing</Link> rate card. Paid compute usage is funded
          through one-time prepaid compute credit packs:
        </p>
        <ul>
          <li>
            <strong>Starter Compute Pack:</strong> $10.00 USD for 1,000 compute credits.
          </li>
          <li>
            <strong>Builder Compute Pack:</strong> $25.00 USD for 2,750 compute credits
            (2,500 base credits + 10% bonus).
          </li>
          <li>
            <strong>Scale Compute Pack:</strong> $100.00 USD for 12,000 compute credits
            (10,000 base credits + 20% bonus).
          </li>
        </ul>
        <p>
          All online credit pack purchases are processed by{" "}
          <strong>Polar (Polar Software, Inc., polar.sh)</strong> acting as our{" "}
          <strong>Merchant of Record</strong>. Polar handles payment processing, tax
          calculation and remittance (including VAT, GST, and sales tax), invoicing, and
          receipts. Your purchase is also subject to{" "}
          <a
            href="https://polar.sh/legal/checkout-buyer-terms"
            target="_blank"
            rel="noreferrer"
          >
            Polar&apos;s Checkout Buyer Terms
          </a>
          .
        </p>
        <p>
          Prepaid compute credits are non-transferable between unrelated accounts, carry no
          cash value, and are deducted as your workspace consumes metered resources. If your
          credit balance reaches zero or hits your configured spending cap, active workloads
          may be paused until you top up your workspace balance. Refund eligibility is
          governed by our <Link href="/refunds">Refund Policy</Link>.
        </p>
      </>
    ),
  },
  {
    id: "customer-content",
    title: "Your Code, Data & Intellectual Property",
    body: (
      <>
        <p>
          You retain full ownership of all source code, container images, databases, files,
          and content (&ldquo;Customer Content&rdquo;) that you deploy or store on Syncbay.
          You grant Syncbay a limited, worldwide, non-exclusive license to clone, build,
          store, transmit, and execute Customer Content solely as necessary to provide,
          secure, and troubleshoot the Services.
        </p>
        <p>
          Syncbay and MSNS-DEV retain all rights, title, and interest in the Syncbay
          platform, control plane, runner software, trademarks, and documentation.
        </p>
      </>
    ),
  },
  {
    id: "acceptable-use",
    title: "Acceptable Use & Enforcement",
    body: (
      <>
        <p>
          You agree to comply with our{" "}
          <Link href="/acceptable-use">Acceptable Use Policy</Link>. You may not use Syncbay
          to host malware, phishing sites, cryptocurrency miners, DDoS infrastructure,
          unsolicited spam systems, or illegal content. We reserve the right to inspect
          abuse reports, throttle traffic, or suspend and terminate offending deployments
          without prior notice when required to protect our network, users, or legal
          obligations.
        </p>
      </>
    ),
  },
  {
    id: "availability",
    title: "Availability, Backups & Beta Features",
    body: (
      <>
        <p>
          While we design Syncbay for high availability with health-checked zero-downtime
          releases, we do not guarantee uninterrupted or error-free operation unless covered
          by a separate written enterprise SLA. You are responsible for maintaining
          independent backups of critical databases, persistent volumes, and object storage.
        </p>
      </>
    ),
  },
  {
    id: "termination",
    title: "Suspension & Termination",
    body: (
      <>
        <p>
          You may stop using the Services and delete your deployments or workspace at any
          time from the Syncbay dashboard or by emailing{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a>. We may suspend or
          terminate your access if you materially breach these Terms or our Acceptable Use
          Policy, engage in fraudulent payment activity or abusive chargebacks, or create
          security risks for the platform.
        </p>
      </>
    ),
  },
  {
    id: "disclaimers",
    title: "Disclaimers & Limitation of Liability",
    body: (
      <>
        <p>
          THE SERVICES ARE PROVIDED &ldquo;AS IS&rdquo; AND &ldquo;AS AVAILABLE&rdquo;
          WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING IMPLIED WARRANTIES
          OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR NON-INFRINGEMENT.
        </p>
        <p>
          TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, SYNCBAY AND MSNS-DEV SHALL NOT
          BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE
          DAMAGES, OR ANY LOSS OF DATA, PROFITS, OR REVENUE. OUR AGGREGATE LIABILITY ARISING
          OUT OF OR RELATING TO THESE TERMS OR THE SERVICES SHALL NOT EXCEED THE TOTAL
          AMOUNT YOU PAID FOR SYNCBAY COMPUTE CREDITS IN THE TWELVE (12) MONTHS PRECEDING
          THE CLAIM.
        </p>
      </>
    ),
  },
  {
    id: "changes-and-contact",
    title: "Changes to Terms & Contact",
    body: (
      <>
        <p>
          We may update these Terms from time to time. When we make material changes, we
          will update the &ldquo;Last updated&rdquo; date at the top of this page and, where
          appropriate, notify workspace owners via email or in-app notice. Continued use of
          the Services after changes take effect constitutes acceptance of the revised
          Terms.
        </p>
        <p>
          For questions regarding these Terms, contact us at{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> or{" "}
          <a href="mailto:admin@syncbay.app">admin@syncbay.app</a>.
        </p>
      </>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalDocument
      activePath="/terms"
      eyebrow="Legal · Terms"
      title="Terms of Service"
      summary="These Terms govern your use of Syncbay's hybrid-compute developer PaaS, managed databases, edge routing, and prepaid compute credit purchases processed via Polar."
      lastUpdated="December 4, 2026"
      sections={SECTIONS}
    />
  );
}
