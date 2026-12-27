import { ogImage, ogSize, ogContentType } from "@/components/marketing/og-image";
import { getCompetitor } from "@/components/marketing/compare-data";

export const alt = "Syncbay comparison";
export const size = ogSize;
export const contentType = ogContentType;

export default async function OpenGraphImage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const competitor = getCompetitor(slug);
  return ogImage(
    competitor ? `Syncbay vs ${competitor.name}` : "Compare Syncbay",
    "Published entry pricing and a feature check, with sources.",
  );
}
