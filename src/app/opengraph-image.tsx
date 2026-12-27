import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Hybrid PaaS for GitHub Deployments";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Hybrid PaaS for GitHub Deployments", "Deploy from GitHub to attached Linux runners, with managed databases, health-checked releases and a web shell.");
}
