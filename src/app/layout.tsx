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

const CANONICAL_ORIGIN = "https://syncbay.app";

function getBaseUrl() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.NEXTAUTH_URL?.trim();
  if (appUrl) {
    return appUrl.startsWith("http") ? appUrl : `https://${appUrl}`;
  }
  return process.env.NODE_ENV === "production" ? CANONICAL_ORIGIN : "http://localhost:3000";
}

export const metadata: Metadata = {
  title: {
    default: "Syncbay — AWS-Powered Hybrid PaaS for GitHub Deployments",
    template: "%s — Syncbay",
  },
  description:
    "Deploy GitHub applications with Syncbay: an AWS-hosted control plane on Amplify and Aurora, plus builds and app runtimes on attached Linux runners. Ship health-checked releases, managed databases, object storage and a web shell.",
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
    "AWS Amplify Gen 3",
    "Amazon Aurora Serverless v2",
    "Amazon EventBridge Scheduler",
    "AWS Lambda",
  ],
  authors: [{ name: "MSNS-DEV", url: "https://github.com/MSNS-DEV" }],
  creator: "MSNS-DEV",
  publisher: "MSNS-DEV",
  metadataBase: new URL(getBaseUrl()),
  alternates: {
    canonical: "https://syncbay.app",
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
    url: "https://syncbay.app",
    title: "Syncbay — AWS-Powered Hybrid PaaS for GitHub Deployments",
    description:
      "An AWS Amplify and Aurora control plane for deploying GitHub apps to attached Linux runners, with Cloudflare-managed ingress, databases, storage and health-checked releases.",
    siteName: "Syncbay",
    images: [
      {
        url: "https://syncbay.app/og-image.png",
        width: 1200,
        height: 630,
        alt: "Syncbay — Hybrid PaaS for GitHub Deploys",
        type: "image/png",
      },
      {
        url: "https://syncbay.app/brand-logo.png",
        width: 600,
        height: 160,
        alt: "Syncbay Official Brand Logo",
        type: "image/png",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay — AWS-Powered Hybrid PaaS for GitHub Deployments",
    description:
      "Deploy GitHub apps to attached Linux runners. AWS-hosted control plane, Aurora database, EventBridge jobs and Cloudflare ingress.",
    images: ["https://syncbay.app/og-image.png"],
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

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://syncbay.app/#organization",
      "name": "MSNS-DEV",
      "url": "https://github.com/MSNS-DEV",
      "logo": "https://syncbay.app/brand-logo.png",
      "image": "https://syncbay.app/syncbay-avatar.png",
      "brand": {
        "@type": "Brand",
        "name": "Syncbay",
        "logo": "https://syncbay.app/brand-icon.png"
      },
      "sameAs": ["https://github.com/MSNS-DEV"],
      "address": {
        "@type": "PostalAddress",
        "addressCountry": "PK"
      }
    },
    {
      "@type": "WebSite",
      "@id": "https://syncbay.app/#website",
      "url": "https://syncbay.app",
      "name": "Syncbay",
      "description": "AWS-hosted hybrid PaaS for GitHub deploys to attached Linux runners",
      "publisher": { "@id": "https://syncbay.app/#organization" }
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://syncbay.app/#application",
      "name": "Syncbay",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Linux (runner hosts), web dashboard",
      "description": "Syncbay is a hybrid PaaS by MSNS-DEV. Its control plane runs on AWS Amplify Gen 3 with Aurora Serverless v2 and EventBridge Scheduler to Lambda; builds and customer applications run on attached Linux runners, with Cloudflare DNS, tunnels and R2 storage.",
      "image": "https://syncbay.app/og-image.png",
      "screenshot": "https://syncbay.app/og-image.png",
      "publisher": { "@id": "https://syncbay.app/#organization" },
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
      "@id": "https://syncbay.app/#faq",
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
        <TRPCProvider>
          <GlobalSpaceBackground />
          {children}
        </TRPCProvider>
      </body>
    </html>
  );
}
