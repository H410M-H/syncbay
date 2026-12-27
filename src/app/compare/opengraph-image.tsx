import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Syncbay vs the Rest";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Syncbay vs the Rest", "Railway, Render, Fly.io, Vercel, Coolify and more — pricing and feature checks with sources.");
}
