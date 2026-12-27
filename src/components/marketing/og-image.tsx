import React from "react";
import { ImageResponse } from "next/og";

/** Shared size/alt exports for the per-page opengraph-image routes. */
export const ogSize = { width: 1200, height: 630 };
export const ogContentType = "image/png";

/**
 * Branded Open Graph card: Syncbay wordmark, page title and a one-line
 * description on the site's dark background. Text only — no metrics,
 * logos or claims beyond the page title itself.
 */
export function ogImage(title: string, subtitle: string) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "linear-gradient(135deg, #050510 0%, #0a1628 60%, #06202e 100%)",
          color: "#f1f5f9",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
            }}
          />
          <div style={{ display: "flex", fontSize: 34, fontWeight: 800, letterSpacing: 2 }}>
            SYNCBAY<span style={{ color: "#06B6D4" }}>.APP</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 72, fontWeight: 900, lineHeight: 1.05 }}>{title}</div>
          <div style={{ fontSize: 32, color: "#94a3b8", lineHeight: 1.35 }}>{subtitle}</div>
        </div>
        <div style={{ fontSize: 26, color: "#38bdf8", fontWeight: 700 }}>
          Hybrid PaaS · Deploy from GitHub · Built in Pakistan by MSNS-DEV
        </div>
      </div>
    ),
    ogSize,
  );
}
