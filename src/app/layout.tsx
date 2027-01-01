import type { Metadata, Viewport } from "next";
import "./globals.css";
import { TRPCProvider } from "@/lib/trpc-client";

export const viewport: Viewport = {
  themeColor: "#050510",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  colorScheme: "dark",
};

const CANONICAL_ORIGIN = "https://www.syncbay.app";

function getBaseUrl() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.NEXTAUTH_URL?.trim();
  if (appUrl) {
    return appUrl.startsWith("http") ? appUrl : `https://${appUrl}`;
  }
  return process.env.NODE_ENV === "production" ? CANONICAL_ORIGIN : "http://localhost:3000";
}

export const metadata: Metadata = {
  title: {
    default: "Syncbay — Hybrid PaaS for GitHub Deployments",
    template: "%s — Syncbay",
  },
  description:
    "Deploy GitHub applications with Syncbay: a Vercel-hosted control plane with platform data in Amazon RDS PostgreSQL on AWS, plus builds and app runtimes on attached Linux runners. Ship health-checked releases, managed databases, object storage and a web shell.",
  keywords: [
    "PaaS",
    "Hybrid PaaS",
    "Docker Deployment",
    "Deploy from GitHub",
    "Nixpacks",
    "Managed PostgreSQL",
    "pgvector",
    "Managed Redis",
    "Valkey",
    "Managed MySQL",
    "Cloudflare R2",
    "PR Preview Environments",
    "Zero-Downtime Deploys",
    "Web Shell",
    "SQL Query Studio",
    "Next.js Hosting",
    "Bring Your Own Server",
    "Vercel",
    "Amazon RDS PostgreSQL",
    "Amazon EC2",
    "Polar Billing",
  ],
  authors: [{ name: "MSNS-DEV", url: "https://github.com/MSNS-DEV" }],
  creator: "MSNS-DEV",
  publisher: "MSNS-DEV",
  metadataBase: new URL(getBaseUrl()),
  alternates: {
    canonical: "https://www.syncbay.app",
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand-icon.png", sizes: "256x256", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
    other: [
      { rel: "mask-icon", url: "/brand-icon.svg", color: "#06B6D4" },
    ],
  },
  manifest: "/site.webmanifest",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "https://www.syncbay.app",
    title: "Syncbay — Hybrid PaaS for GitHub Deployments",
    description:
      "A Vercel-hosted control plane with Amazon RDS PostgreSQL data on AWS for deploying GitHub apps to attached Linux runners, with databases, R2 storage and health-checked releases.",
    siteName: "Syncbay",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay — Hybrid PaaS for GitHub Deployments",
    description:
      "Deploy GitHub apps to attached Linux runners. Vercel-hosted control plane, Amazon RDS PostgreSQL database on AWS and Linux runner hosts.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  verification: {
    google: "qVvnSnZjUZ8x-pkUnZD5ZQJ9-YbWL51GUgHE30sgNSs",
  },
};

import { GlobalSpaceBackground } from "@/components/ui/global-space-background";

// Organization, WebSite and SoftwareApplication structured data, injected
// site-wide from the root layout. FAQPage lives on the home page only,
// where the FAQ is actually visible (Google requires FAQ structured data
// to match visible content).
const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://www.syncbay.app/#organization",
      "name": "Syncbay",
      "alternateName": ["Syncbay Technologies", "Syncbay PaaS"],
      "url": "https://www.syncbay.app",
      "email": "admin@syncbay.app",
      "parentOrganization": { "@type": "Organization", "name": "MSNS-DEV", "url": "https://github.com/MSNS-DEV" },
      "contactPoint": { "@type": "ContactPoint", "email": "admin@syncbay.app", "contactType": "customer support" },
      "logo": "https://www.syncbay.app/brand-logo.png",
      "image": "https://www.syncbay.app/syncbay-avatar.png",
      "brand": {
        "@type": "Brand",
        "name": "Syncbay",
        "logo": "https://www.syncbay.app/brand-icon.png"
      },
      "sameAs": ["https://github.com/MSNS-DEV", "https://github.com/H410M-H/syncbay", "https://www.instagram.com/syncbay.app"],
      "address": {
        "@type": "PostalAddress",
        "addressCountry": "PK"
      }
    },
    {
      "@type": "WebSite",
      "@id": "https://www.syncbay.app/#website",
      "url": "https://www.syncbay.app",
      "name": "Syncbay",
      "alternateName": "Syncbay PaaS",
      "description": "Hybrid PaaS for GitHub deploys to attached Linux runners",
      "publisher": { "@id": "https://www.syncbay.app/#organization" }
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://www.syncbay.app/#application",
      "name": "Syncbay",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Linux (runner hosts), web dashboard",
      "description": "Syncbay is a hybrid PaaS by MSNS-DEV. Its control plane and DNS run on Vercel, with platform data in Amazon RDS PostgreSQL on AWS; builds and customer applications run on attached Linux runners (Syncbay-managed EC2 or your own server), with Cloudflare R2 storage. Billing is through Polar as Merchant of Record.",
      "image": "https://www.syncbay.app/og-image.png",
      "screenshot": "https://www.syncbay.app/og-image.png",
      "publisher": { "@id": "https://www.syncbay.app/#organization" },
      "offers": [
        { "@type": "Offer", "name": "Free", "price": "0", "priceCurrency": "USD" },
        { "@type": "Offer", "name": "Hobby", "price": "5", "priceCurrency": "USD" },
        { "@type": "Offer", "name": "Pro", "price": "15", "priceCurrency": "USD" },
        { "@type": "Offer", "name": "Max", "price": "50", "priceCurrency": "USD" },
        { "@type": "Offer", "name": "Team", "price": "100", "priceCurrency": "USD" }
      ],
      "featureList": [
        "Deploy from GitHub with Dockerfile, Syncbay-generated Dockerfiles or Nixpacks",
        "Health-checked zero-downtime releases, instant rollback, restart and pause",
        "Always-on services by default; opt-in scale-to-zero",
        "PR preview environments",
        "Managed PostgreSQL (pgvector), Redis/Valkey and MySQL",
        "Cloudflare R2 buckets and persistent volumes",
        "In-browser web shell and read-only-by-default Query Studio",
        "Custom domains with TLS, WAF rules, rate limits and canary releases",
        "Usage-based billing with spending caps"
      ]
    }
  ]
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-cyan-400 focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-black"
        >
          Skip to content
        </a>
        <TRPCProvider>
          <GlobalSpaceBackground />
          {children}
        </TRPCProvider>
      </body>
    </html>
  );
}
