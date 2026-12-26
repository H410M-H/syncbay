import type { Metadata } from "next";
import { StatusPageClient } from "./StatusClient";

export const metadata: Metadata = {
  title: "Status",
  description:
    "Live status of the Syncbay control plane, runner, app health checks and ingress — measured checks only, with unmonitored systems labelled as such.",
  alternates: {
    canonical: "https://www.syncbay.app/status",
  },
  openGraph: {
    type: "website",
    siteName: "Syncbay",
    title: "Syncbay Status",
    description:
      "Live checks of the Syncbay control plane, runner and ingress. No invented uptime numbers.",
    url: "https://www.syncbay.app/status",
    images: [
      {
        url: "https://www.syncbay.app/og-image.png",
        width: 1200,
        height: 630,
        alt: "Syncbay Status",
        type: "image/png",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncbay Status",
    description: "Live checks of the Syncbay control plane, runner and ingress.",
    images: ["https://www.syncbay.app/og-image.png"],
  },
};

export default function StatusPage() {
  return <StatusPageClient />;
}
