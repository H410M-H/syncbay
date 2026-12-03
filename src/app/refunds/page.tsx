import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Refund & Cancellation Policy",
  description:
    "Refund eligibility, cancellation rules, and Polar.sh Merchant of Record billing terms for Syncbay prepaid compute credit packs.",
  alternates: {
    canonical: "https://www.syncbay.app/refunds",
  },
};

const SECTIONS: LegalSection[] = [
  {
    id: "merchant-of-record",
    title: "Merchant of Record (Polar)",
    body: (
      <>
        <p>
          All paid purchases on Syncbay are processed by{" "}
          <strong>Polar (Polar Software, Inc., polar.sh)</strong> as our{" "}
          <strong>Merchant of Record</strong>. Polar handles checkout, collects applicable
          sales tax/VAT/GST, issues your official receipt/invoice, and processes approved
          refunds back to your original payment method. Your card or bank statement may
          display &ldquo;Polar&rdquo; as the charge descriptor.
        </p>
      </>
    ),
  },
  {
    id: "what-we-sell",
    title: "Prepaid Compute Credit Packs (No Auto-Renewing Subscriptions)",
    body: (
      <>
        <p>
          Syncbay sells one-time prepaid compute credit packs triggered directly from inside
          your authenticated Syncbay workspace dashboard:
        </p>
        <ul>
          <li>
            <strong>Starter Compute Pack:</strong> $10.00 USD — 1,000 compute credits.
          </li>
          <li>
            <strong>Builder Compute Pack:</strong> $25.00 USD — 2,750 compute credits
            (includes 10% bonus credits).
          </li>
          <li>
            <strong>Scale Compute Pack:</strong> $100.00 USD — 12,000 compute credits
            (includes 20% bonus credits).
          </li>
        </ul>
        <p>
          Because credit packs are <strong>one-time purchases</strong>, you will never be
          automatically rebilled or charged a recurring subscription fee without explicitly
          initiating a new top-up.
        </p>
      </>
    ),
  },
  {
    id: "refund-eligibility",
    title: "14-Day Refund Window & Eligibility",
    body: (
      <>
        <ul>
          <li>
            <strong>Unused Credit Packs (Within 14 Days):</strong> If you purchased a
            compute credit pack within the past <strong>14 calendar days</strong> and have
            not consumed the credits, you are eligible for a full refund—no questions asked.
          </li>
          <li>
            <strong>Billing Errors &amp; Duplicate Charges:</strong> If you were charged in
            error, billed twice for the same order, or experienced a verified platform
            outage that prevented you from using your purchased credits, contact us and we
            will issue an appropriate refund or credit adjustment.
          </li>
          <li>
            <strong>Consumed Credits:</strong> Compute credits that have already been spent
            on active container runtime, build minutes, managed databases, or network egress
            are generally non-refundable, except where required by applicable consumer
            protection law.
          </li>
          <li>
            <strong>Statutory Consumer Rights:</strong> Nothing in this policy limits any
            mandatory statutory refund or withdrawal rights you may have under local
            consumer law (including EU/EEA and UK consumer protection rules).
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "how-to-request",
    title: "How to Request a Refund",
    body: (
      <>
        <p>You can request a refund through either channel:</p>
        <ul>
          <li>
            <strong>Email Syncbay Support:</strong> Send your workspace name, the email
            address used at checkout, and your Polar order ID (from your receipt) to{" "}
            <a href="mailto:support@syncbay.app">support@syncbay.app</a> or{" "}
            <a href="mailto:admin@syncbay.app">admin@syncbay.app</a>. We review requests
            within 2 business days.
          </li>
          <li>
            <strong>Contact Polar Directly:</strong> Because Polar is the Merchant of Record
            on your receipt, you may also reach Polar support at{" "}
            <a href="mailto:support@polar.sh">support@polar.sh</a>.
          </li>
        </ul>
        <p>
          Once approved, Polar returns the refund to your original payment method. Bank and
          card posting times typically take <strong>5–10 business days</strong>. When a
          refund is issued, Syncbay automatically reverses the refunded pack&apos;s credits
          from your workspace balance via our billing webhook.
        </p>
      </>
    ),
  },
  {
    id: "cancellation",
    title: "Stopping Usage & Closing Your Workspace",
    body: (
      <>
        <p>
          Because Syncbay uses prepaid credit top-ups rather than recurring subscriptions,
          there is no recurring plan you need to cancel to avoid future charges. To stop
          consuming your remaining credit balance at any time, simply pause or delete your
          running services and databases in the Syncbay dashboard.
        </p>
      </>
    ),
  },
  {
    id: "chargebacks",
    title: "Disputes & Chargebacks",
    body: (
      <>
        <p>
          If you notice an unfamiliar charge or have a billing issue, please contact{" "}
          <a href="mailto:support@syncbay.app">support@syncbay.app</a> first—we resolve
          legitimate billing issues quickly without the delay of a bank dispute. Accounts
          that initiate fraudulent or abusive chargebacks on consumed compute may be
          suspended in accordance with our <Link href="/terms">Terms of Service</Link>.
        </p>
      </>
    ),
  },
];

export default function RefundsPage() {
  return (
    <LegalDocument
      activePath="/refunds"
      eyebrow="Legal · Billing & Refunds"
      title="Refund & Cancellation Policy"
      summary="Clear refund rules for Syncbay prepaid compute credit packs, how Polar processes refunds as Merchant of Record, and how to stop usage at any time."
      lastUpdated="December 4, 2026"
      sections={SECTIONS}
    />
  );
}
