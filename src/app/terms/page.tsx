import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Terms of Service governing your use of the Syncbay hybrid-compute PaaS platform, managed databases, subscription plans, and prepaid compute credit packs.",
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
        <p>
          Pull-request preview environments are created from your connected GitHub
          repository and are automatically torn down when the pull request is closed or
          merged. Preview URLs are publicly reachable by anyone who has the link; do not
          use previews with production data or production secrets.
        </p>
        <p>
          Services run always-on by default. If you enable scale-to-zero for a service,
          we may stop it while it is idle and start it again on the next request; the
          first request after an idle period will be slower while the service wakes.
          Sleeping services do not run background jobs or scheduled tasks.
        </p>
      </>
    ),
  },
  {
    id: "billing",
    title: "Billing, Plans, Credits & Payment Processors",
    body: (
      <>
        <p>
          Syncbay meters platform resource consumption—including active CPU seconds,
          memory GiB-hours, and network egress—according to our published{" "}
          <Link href="/pricing">Usage Pricing</Link> rate card. Usage is recorded hourly
          and priced per workspace. You can pay for Syncbay through a monthly
          subscription plan, prepaid compute credit packs, and monthly usage invoicing
          for consumption not covered by credits, and you may use more than one at the
          same time.
        </p>
        <p>
          <strong>Subscription plans.</strong> We offer Free, Hobby, Pro, Max, Team, and
          Enterprise plans. Paid plans are billed in advance, monthly or annually,
          and renew automatically each billing period until cancelled. Annual billing
          is priced at ten times the monthly price (two months free). Each paid plan
          includes compute credits equal to the price paid — granted monthly on
          monthly billing, and in full for the year up front on annual billing — and
          sets limits on services, workspace members, and custom domains, as shown on
          our <Link href="/pricing">Pricing</Link> page. Included credits are applied
          to your metered usage. You may cancel a subscription at any time from
          Dashboard → Usage &amp; Billing or through Manage billing (the Polar
          customer portal, where saved cards, invoices, plan changes and cancellation
          are managed); cancellation takes effect at the end of the current billing
          period, and you keep your plan&apos;s limits and included credits until
          then. If a subscription payment fails, your services are stopped and paid
          limits no longer apply immediately; we retain your plan for a 10-day grace
          period and notify workspace owners and administrators daily, so updating
          your payment method in Manage billing within grace restores the same plan.
          After the grace period the workspace is downgraded to Free plan limits,
          which may prevent creating new services, inviting members, or adding custom
          domains until you resubscribe or reduce usage. Enterprise and complimentary
          plans may be assigned manually by Syncbay staff and are not sold through
          Polar checkout.
        </p>
        <p>
          <strong>Prepaid compute credit packs.</strong> You may also buy one-time
          prepaid credit packs: Starter Compute Pack, $10.00 USD for 1,000 compute
          credits; Builder Compute Pack, $25.00 USD for 2,750 compute credits (2,500
          base credits + 10% bonus); and Scale Compute Pack, $100.00 USD for 12,000
          compute credits (10,000 base credits + 20% bonus). Prepaid credits are
          non-transferable between unrelated accounts, carry no cash value, and are
          applied against your metered usage.
        </p>
        <p>
          <strong>Monthly usage invoicing.</strong> At the end of each calendar month
          (UTC) we total your workspace&apos;s metered usage, apply any available
          credits, and invoice the remainder. Usage beyond your credits is payable
          through Polar (credit packs or your plan); there is no card-on-file
          auto-charge. If a balance remains unpaid, we may restrict new deployments,
          pause running services, and ultimately suspend the workspace until the
          balance is paid. You remain responsible for usage charges incurred before any suspension
          or cancellation.
        </p>
        <p>
          <strong>Payment processor.</strong> Subscription payments, prepaid credit
          pack purchases and usage charges are processed by{" "}
          <strong>Polar (Polar Software, Inc., polar.sh)</strong> acting as
          our <strong>Merchant of Record</strong>; Polar handles payment processing, tax
          calculation and remittance (including VAT, GST, and sales tax), invoicing, and
          receipts for those purchases, and your purchase is also subject to{" "}
          <a
            href="https://polar.sh/legal/checkout-buyer-terms"
            target="_blank"
            rel="noreferrer"
          >
            Polar&apos;s Checkout Buyer Terms
          </a>
          . We do not collect or store your full payment card number. Prices are in US
          dollars and, except where Polar collects tax as Merchant of Record, exclude
          taxes, which may be added where required.
        </p>
        <p>
          <strong>Spending caps.</strong> Workspace owners and administrators may set a
          monthly spending cap. We email workspace owners when month-to-date usage
          reaches 80% of the cap, and when it reaches 100% we pause the workspace&apos;s
          running services for the rest of that calendar month (UTC); sleeping services
          do not wake while the cap is reached. Paused services stay paused until a
          workspace owner or administrator raises or removes the cap and resumes them. A
          spending cap is a safety control, not a guarantee: usage already recorded
          remains payable, and because metering is hourly, a small overage above the cap
          is possible.
        </p>
        <p>
          <strong>Price changes.</strong> We may change plan prices, credit pack prices,
          and usage rates. Changes apply from your next billing period or next purchase
          after we give reasonable notice by email or in-app notice. Continued use after
          a change takes effect constitutes acceptance. Refund eligibility is governed
          by our <Link href="/refunds">Refund Policy</Link>.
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
          While we design Syncbay for high availability with health-checked,
          zero-downtime releases, we do not guarantee uninterrupted or error-free
          operation unless covered by a separate written enterprise SLA. Features
          labelled beta, preview, or experimental are provided as-is, may change or be
          withdrawn, and are excluded from any SLA.
        </p>
        <p>
          For managed PostgreSQL databases we take automated backups on a weekly
          schedule and store them in Cloudflare R2 object storage, and you can trigger
          a backup on demand from the dashboard. These backups are a platform safety
          measure, not a backup service: we do not guarantee that a backup exists for
          any particular point in time, that a restore will succeed, or how long
          backups are retained, and one-click restore is not currently available. You
          are responsible for maintaining independent backups of critical databases,
          persistent volumes, and object storage, and for testing that you can restore
          them.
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
          You may stop using the Services at any time. You may pause or delete services
          and projects from the Syncbay dashboard; deleting a project stops its services
          and removes its domains. Deleting services or projects does not cancel a paid
          subscription—cancel it separately in Dashboard → Usage &amp; Billing. To close
          your account or workspace, email{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a>.
        </p>
        <p>
          Before deleting a project or closing your account, export anything you need.
          After deletion we may permanently delete the associated Customer Content—
          including databases, volumes, object storage, and backups—after a reasonable
          period, and we are not obliged to recover it. Amounts already invoiced or
          usage already incurred remain payable after termination. Unused prepaid
          credits are handled under our <Link href="/refunds">Refund Policy</Link>.
        </p>
        <p>
          We may suspend or terminate your access if you materially breach these Terms
          or our <Link href="/acceptable-use">Acceptable Use Policy</Link>, engage in
          fraudulent payment activity or abusive chargebacks, fail to pay invoiced
          amounts, or create security risks for the platform. Where a breach can be
          cured and does not pose an urgent risk, we will normally give notice and a
          reasonable opportunity to cure before termination. If you believe a suspension
          was made in error, contact{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> and we will
          review it.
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
    id: "general",
    title: "General",
    body: (
      <>
        <p>
          <strong>Indemnity.</strong> You will indemnify Syncbay and MSNS-DEV against
          claims arising from your Customer Content, your use of the Services in breach
          of these Terms or the Acceptable Use Policy, or your violation of law or
          third-party rights.
        </p>
        <p>
          <strong>Assignment; severability; entire agreement.</strong> You may not assign
          these Terms without our consent; we may assign them in connection with a
          merger, acquisition, or sale of assets. If any provision is unenforceable, the
          rest remains in effect. These Terms, the Privacy Policy, the Refund Policy,
          and the Acceptable Use Policy are the entire agreement for the Services.
        </p>
        <p>
          <strong>Export and sanctions.</strong> You may not use the Services in
          violation of applicable export-control or sanctions laws, or provide access to
          anyone prohibited from receiving them.
        </p>
        <p>
          <strong>Feedback.</strong> If you send us suggestions or feedback, we may use
          them without restriction or compensation, and you retain ownership of your
          Customer Content as described above.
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
      summary="These Terms govern your use of Syncbay's hybrid-compute developer PaaS, managed databases, edge routing, subscription plans and prepaid compute credit packs, billed via Polar as Merchant of Record."
      lastUpdated="December 27, 2026"
      sections={SECTIONS}
    />
  );
}
