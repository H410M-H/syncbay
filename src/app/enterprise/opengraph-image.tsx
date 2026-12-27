import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";

export const alt = "Syncbay — Teams & Own Servers";
export const size = ogSize;
export const contentType = ogContentType;

export default function OpenGraphImage() {
  return ogImage("Teams & Own Servers", "Workspace roles, audit log, usage billing — on our runners or your own Linux server.");
}
