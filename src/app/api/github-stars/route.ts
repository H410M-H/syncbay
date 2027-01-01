import { NextResponse } from "next/server";

/**
 * Live star count for the public Syncbay repository, fetched from the
 * GitHub API with ISR revalidation (1 hour). Returns { stars: null } on
 * any failure so the footer badge can hide itself rather than show a
 * stale or invented number.
 */
export async function GET() {
  try {
    const res = await fetch("https://api.github.com/repos/H410M-H/syncbay", {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: 3600 },
    });
    if (!res.ok) return NextResponse.json({ stars: null }, { headers: { "Cache-Control": "no-store" } });
    const data: unknown = await res.json();
    const stars =
      data && typeof data === "object" && "stargazers_count" in data
        ? (data as { stargazers_count: unknown }).stargazers_count
        : null;
    return NextResponse.json(
      { stars: typeof stars === "number" ? stars : null },
      {
        headers: {
          "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
          "CDN-Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
        },
      }
    );
  } catch {
    return NextResponse.json({ stars: null }, { headers: { "Cache-Control": "no-store" } });
  }
}
