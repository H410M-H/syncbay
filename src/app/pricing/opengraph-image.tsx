import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Usage Pricing";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Usage Pricing", "Pay for what runs. No per-seat fees, spending caps built in.");
}
