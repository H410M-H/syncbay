import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Trust Center";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Trust Center", "Security controls, subprocessors and live status — stated plainly.");
}
