import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Changelog";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Changelog", "What shipped, release by release, from the public roadmap.");
}
