import { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL && !process.env.NEXT_PUBLIC_APP_URL.includes("localhost")
      ? process.env.NEXT_PUBLIC_APP_URL
      : "https://www.syncbay.app";

  return {
    rules: [
      {
        userAgent: "*",
        allow: [
          "/",
          "/pricing",
          "/enterprise",
          "/templates",
          "/docs",
          "/compare",
          "/roadmap",
          "/status",
          "/terms",
          "/privacy",
          "/refunds",
          "/acceptable-use",
          "/report-abuse",
                    "/api/v1/openapi.json",
          "/api/geo/locate",
          "/llms.txt",
          "/og-image.png",
          "/brand-logo.png",
          "/brand-icon.png",
          "/brand-icon-tight.png",
          "/brand-icon.svg",
          "/syncbay-avatar.png",
          "/site.webmanifest",
        ],
        disallow: [
          "/dashboard/",
          "/api/deployments/",
          "/api/trpc/",
          "/invite/",
        ],
      },
      {
        userAgent: "Googlebot",
        allow: [
          "/",
          "/pricing",
          "/enterprise",
          "/templates",
          "/docs",
          "/compare",
          "/roadmap",
          "/status",
          "/terms",
          "/privacy",
          "/refunds",
          "/acceptable-use",
          "/report-abuse",
                    "/og-image.png",
          "/brand-logo.png",
          "/brand-icon.png",
          "/brand-icon-tight.png",
          "/brand-icon.svg",
          "/syncbay-avatar.png",
        ],
        disallow: ["/dashboard/", "/api/trpc/", "/invite/"],
      },
      {
        userAgent: "Bingbot",
        allow: [
          "/",
          "/pricing",
          "/enterprise",
          "/templates",
          "/docs",
          "/compare",
          "/roadmap",
          "/status",
          "/terms",
          "/privacy",
          "/refunds",
          "/acceptable-use",
          "/report-abuse",
                    "/og-image.png",
          "/brand-logo.png",
          "/brand-icon.png",
          "/brand-icon-tight.png",
          "/brand-icon.svg",
          "/syncbay-avatar.png",
        ],
        disallow: ["/dashboard/", "/api/trpc/", "/invite/"],
      },
      {
        userAgent: ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot"],
        allow: ["/", "/pricing", "/enterprise", "/templates", "/docs", "/compare", "/roadmap", "/llms.txt", "/api/v1/openapi.json"],
        disallow: ["/dashboard/", "/api/trpc/", "/invite/", "/auth/"],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
    host: baseUrl,
  };
}
