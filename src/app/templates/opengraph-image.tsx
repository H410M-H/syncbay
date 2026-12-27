import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — One-Click Templates";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("One-Click Templates", "Open-source starter apps with their databases declared in syncbay.json.");
}
