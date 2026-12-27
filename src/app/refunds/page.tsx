import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Refund & Cancellation Policy",
  description:
    "Refund eligibility, subscription cancellation, and billing terms for Syncbay plans and prepaid compute credit packs.",
  alternates: {
    canonical: "https://www.syncbay.app/refunds",
  },
};

const SECTIONS: LegalSection[] = [
  {
    id: "merchant-of-record",
    title: "How Billing Works: Polar",
    body: (
      <>
        <p>
          Syncbay bills through one payment provider. <strong>Polar (Polar Software, Inc., polar.sh)</strong>{" "} processes subscription plans, prepaid compute credit pack purchases and usage charges as our{" "}
          <strong>Merchant of Record</strong>: Polar handles checkout, collects applicable
          sales tax/VAT/GST, issues your official receipt/invoice for pack purchases, and
          processes approved pack refunds back to your original payment method. Your card
          or bank statement may display &ldquo;Polar&rdquo; as the descriptor for credit
          pack purchases.
        </p>
      </>
    ),
  },
  {
    id: "what-we-sell",
    title: "What We Sell: Subscriptions and Prepaid Credit Packs",
    body: (
      <>
        <p>
          Syncbay sells subscription plans (Hobby, Pro, Max, Team, and
          Enterprise) billed monthly or annually — annual is ten times the monthly
          price, two months free, with the full year of included credits granted up
          front — and one-time prepaid compute credit packs, all billed through Polar,
          purchased from inside your authenticated Syncbay workspace dashboard:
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
          Credit packs are one-time purchases: buying a pack never starts a recurring
          charge. Subscriptions are different: they{" "}
          <strong>renew automatically each billing period (monthly or annual) until
          cancelled</strong>, and usage not covered by credits is payable through
          Polar. Saved cards, invoices, plan changes and cancellation live in Manage
          billing, the Polar customer portal linked from Dashboard → Usage &amp;
          Billing; Syncbay never stores your card details. The rest of this policy explains refunds
          and cancellation for both.
        </p>
      </>
    ),
  },
  {
    id: "subscription-cancellation",
    title: "Cancelling a Subscription",
    body: (
      <>
        <p>
          You may cancel a paid subscription at any time in Dashboard → Usage &amp;
          Billing or in Manage billing (the Polar customer portal). Cancellation
          takes effect at the end of the current billing period:
          you keep your plan&apos;s limits and included credits until then, and you will
          not be charged again unless you resubscribe. We do not refund the current
          period on cancellation except where required by applicable consumer law.
          Cancelling a subscription does not delete your services or data, and deleting
          services or projects does not cancel your subscription. Usage already incurred
          remains payable after cancellation. If a renewal payment fails, services are
          stopped immediately and paid limits no longer apply; we retain your plan for
          a 10-day grace period with daily email notices to workspace owners and
          administrators, and updating your payment method in Manage billing within
          grace restores the same plan. After grace, the workspace is downgraded to
          the Free plan and services remain paused until you resubscribe or resume
          what Free allows.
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
            <strong>Partially Used Credit Packs:</strong> If you request a refund within
            14 calendar days and part of the pack has been consumed, contact us and we
            will review a refund of the unused portion; where the credits have
            substantially been spent, a refund may be declined.
          </li>
          <li>
            <strong>Subscription and Usage Charges (Polar):</strong> If a
            subscription or usage-invoice charge was made in error, duplicated, or for
            usage you did not incur, contact us and we will refund or credit the incorrect
            amount to your original payment method via Polar. Correctly metered usage is
            not refundable except where required by law.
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
          Once approved, refunds return to your original payment method via Polar. Bank and card posting times typically take{" "}
          <strong>5–10 business days</strong>. When a credit pack refund is issued,
          Syncbay automatically reverses the refunded pack&apos;s credits from your
          workspace balance via our billing webhook.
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
          To stop all future charges you must do both: cancel any paid subscription in
          Dashboard → Usage &amp; Billing, and pause or delete running services and
          databases so no further usage is metered. To close your account or workspace
          entirely, email <a href="mailto:support@syncbay.app">support@syncbay.app</a>;
          outstanding invoiced amounts remain payable.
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
      summary="Clear refund rules for Syncbay prepaid compute credit packs, how subscription cancellation works, and how to stop usage at any time."
      lastUpdated="December 27, 2026"
      sections={SECTIONS}
    />
  );
}
