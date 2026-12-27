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
    "Deploy GitHub applications with Syncbay: a Vercel-hosted control plane with Aurora data on AWS, plus builds and app runtimes on attached Linux runners. Ship health-checked releases, managed databases, object storage and a web shell.",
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
    "Amazon Aurora Serverless v2",
    "Amazon EventBridge Scheduler",
    "AWS Lambda",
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
      "A Vercel-hosted control plane with Aurora data on AWS for deploying GitHub apps to attached Linux runners, with Cloudflare-managed ingress, databases, storage and health-checked releases.",
    siteName: "Syncbay",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay — Hybrid PaaS for GitHub Deployments",
    description:
      "Deploy GitHub apps to attached Linux runners. Vercel-hosted control plane, Aurora database on AWS, EventBridge jobs and Cloudflare ingress.",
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
import { FAQS } from "@/components/marketing/faq-data";

// Organization, WebSite, SoftwareApplication and FAQPage (from faq-data.ts)
// structured data, injected site-wide from the root layout — so the home
// and pricing pages carry it without duplicating the script per page.
const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://www.syncbay.app/#organization",
      "name": "MSNS-DEV",
      "url": "https://github.com/MSNS-DEV",
      "logo": "https://www.syncbay.app/brand-logo.png",
      "image": "https://www.syncbay.app/syncbay-avatar.png",
      "brand": {
        "@type": "Brand",
        "name": "Syncbay",
        "logo": "https://www.syncbay.app/brand-icon.png"
      },
      "sameAs": ["https://github.com/MSNS-DEV"],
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
      "description": "Hybrid PaaS for GitHub deploys to attached Linux runners",
      "publisher": { "@id": "https://www.syncbay.app/#organization" }
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://www.syncbay.app/#application",
      "name": "Syncbay",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Linux (runner hosts), web dashboard",
      "description": "Syncbay is a hybrid PaaS by MSNS-DEV. Its control plane runs on Vercel, with Aurora Serverless v2 data and EventBridge Scheduler to Lambda on AWS; builds and customer applications run on attached Linux runners, with Cloudflare DNS, tunnels and R2 storage.",
      "image": "https://www.syncbay.app/og-image.png",
      "screenshot": "https://www.syncbay.app/og-image.png",
      "publisher": { "@id": "https://www.syncbay.app/#organization" },
      "featureList": [
        "Deploy from GitHub with Dockerfile, Syncbay-generated Dockerfiles or Nixpacks",
        "Health-checked zero-downtime releases, instant rollback, restart and pause",
        "Always-on services by default; opt-in scale-to-zero",
        "PR preview environments",
        "Managed PostgreSQL (pgvector), Redis/Valkey and MySQL",
        "Cloudflare R2 buckets and persistent volumes",
        "In-browser web shell and read-only-by-default Query Studio",
        "Custom domains with TLS via Cloudflare, WAF rules, rate limits and canary releases",
        "Usage-based billing with spending caps"
      ]
    },
    {
      "@type": "FAQPage",
      "@id": "https://www.syncbay.app/#faq",
      "mainEntity": FAQS.map((faq) => ({
        "@type": "Question",
        "name": faq.question,
        "acceptedAnswer": { "@type": "Answer", "text": faq.answer }
      }))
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
