import type { Metadata } from "next";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata: Metadata = pageMetadata({
  title: "Documentation",
  description: "Syncbay documentation: deploying from GitHub, builds, services, databases, buckets, domains, the REST API, logs, the web shell, security and billing.",
  path: "/docs",
  socialTitle: "Syncbay Documentation",
});

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
