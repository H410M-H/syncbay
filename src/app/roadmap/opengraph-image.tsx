import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Roadmap & Release History";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Roadmap & Release History", "What shipped in each release and what is planned next.");
}
