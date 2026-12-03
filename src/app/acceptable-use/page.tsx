import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, type LegalSection } from "@/components/legal/legal-document";

export const metadata: Metadata = {
  title: "Acceptable Use Policy",
  description:
    "Rules and prohibited workloads for hosting applications, containers, and databases on Syncbay.",
  alternates: {
    canonical: "https://www.syncbay.app/acceptable-use",
  },
};

const SECTIONS: LegalSection[] = [
  {
    id: "purpose",
    title: "Purpose",
    body: (
      <>
        <p>
          Syncbay provides shared and hybrid cloud infrastructure for legitimate software
          development, web applications, APIs, and databases. This Acceptable Use Policy
          (&ldquo;AUP&rdquo;) defines prohibited activities to keep the platform safe,
          reliable, and compliant for all customers and network partners. This AUP is part
          of our <Link href="/terms">Terms of Service</Link>.
        </p>
      </>
    ),
  },
  {
    id: "prohibited-activities",
    title: "Prohibited Workloads & Activities",
    body: (
      <>
        <p>You may not use Syncbay—or allow others to use your deployments—to:</p>
        <ul>
          <li>
            <strong>Malware, Phishing &amp; Fraud:</strong> Host, distribute, or operate
            phishing pages, credential harvesters, ransomware, trojans, command-and-control
            (C2) servers, or deceptive financial scams.
          </li>
          <li>
            <strong>Network Attacks &amp; Unauthorized Scanning:</strong> Launch DDoS or DoS
            attacks, port scanning, brute-force attacks, vulnerability exploitation, or
            unauthorized penetration testing against third-party systems.
          </li>
          <li>
            <strong>Cryptocurrency Mining &amp; Resource Abuse:</strong> Run proof-of-work
            cryptocurrency miners, traffic-exchange bots, open proxies/relays intended for
            abuse, or workloads designed to exhaust shared runner CPU, memory, disk, or
            network quotas.
          </li>
          <li>
            <strong>Spam &amp; Unsolicited Bulk Messaging:</strong> Send bulk unsolicited
            email (spam), SMS spam, or automated scraping/harassment campaigns.
          </li>
          <li>
            <strong>Illegal &amp; Harmful Content:</strong> Host, transmit, or facilitate
            child sexual abuse material (CSAM), terrorism or violent extremism, illegal
            weapons/drug marketplaces, or content that violates applicable law.
          </li>
          <li>
            <strong>Intellectual Property Infringement:</strong> Distribute pirated
            software, copyrighted media, or counterfeit materials without authorization.
          </li>
          <li>
            <strong>Platform Tampering:</strong> Attempt to escape container isolation,
            probe Syncbay&apos;s control plane or runner host internals, bypass WAF rules or
            spending caps, or abuse free tiers via multiple fake accounts.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "enforcement",
    title: "Monitoring & Enforcement",
    body: (
      <>
        <p>
          We maintain automated abuse telemetry, WAF protections, and manual moderation
          review. If a deployment violates this AUP, we may immediately throttle, pause, or
          terminate the offending service or workspace—with or without prior notice for
          high-severity threats such as phishing, malware, or active attacks—and preserve
          relevant logs where required by law.
        </p>
      </>
    ),
  },
  {
    id: "report-abuse",
    title: "Reporting Abuse or Copyright Claims",
    body: (
      <>
        <p>
          To report phishing, malware, spam, copyright infringement, or any other violation
          hosted on a Syncbay subdomain or custom domain, submit a report at{" "}
          <Link href="/report-abuse">syncbay.app/report-abuse</Link> (no account required)
          or email <a href="mailto:abuse@syncbay.app">abuse@syncbay.app</a> with the
          offending URL and supporting details. Urgent security reports are prioritized.
        </p>
      </>
    ),
  },
];

export default function AcceptableUsePage() {
  return (
    <LegalDocument
      activePath="/acceptable-use"
      eyebrow="Legal · Trust & Safety"
      title="Acceptable Use Policy"
      summary="Standards for hosting containers, web services, and databases on Syncbay, plus how to report abusive workloads."
      lastUpdated="December 4, 2026"
      sections={SECTIONS}
    />
  );
}
