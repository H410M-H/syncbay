import type { Metadata } from "next";

const ORIGIN = "https://www.syncbay.app";

/**
 * Per-page metadata with its own canonical, OpenGraph and Twitter card.
 * Pages that set only title/description inherit the root layout's canonical
 * and OG/Twitter, which tells search engines they are duplicates of the
 * homepage — every public page should build its metadata through here.
 */
export function pageMetadata(input: {
  title: string;
  description: string;
  /** Absolute path, e.g. "/docs". */
  path: string;
  /** Social-card title when it should differ from the page title. */
  socialTitle?: string;
  /** Social-card description when it should differ from the page description. */
  socialDescription?: string;
}): Metadata {
  const url = `${ORIGIN}${input.path}`;
  const socialTitle = input.socialTitle ?? input.title;
  const socialDescription = input.socialDescription ?? input.description;
  return {
    title: input.title,
    description: input.description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: "Syncbay",
      title: socialTitle,
      description: socialDescription,
      url,
    },
    twitter: {
      card: "summary_large_image",
      title: socialTitle,
      description: socialDescription,
    },
  };
}
