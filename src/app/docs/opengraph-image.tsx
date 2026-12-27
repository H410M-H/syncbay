import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Documentation";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Documentation", "Deploying from GitHub, builds, databases, domains, the REST API, logs and billing.");
}
