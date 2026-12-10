import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  ...(process.env.SYNCBAY_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  deploymentId: process.env.SYNCBAY_DEPLOYMENT_ID,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
