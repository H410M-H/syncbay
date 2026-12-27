"use client";

import React, { useEffect, useState } from "react";

/**
 * GitHub star badge for the public H410M-H/syncbay repository. The count
 * comes from /api/github-stars (server-side fetch of api.github.com with
 * hourly ISR revalidation); the badge renders nothing until a real count
 * arrives, and stays hidden if GitHub cannot be reached.
 */
export function GitHubStars() {
  const [stars, setStars] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/github-stars")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { stars?: number | null }) => {
        if (!cancelled && typeof data.stars === "number") setStars(data.stars);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, []);

  if (stars === null) return null;

  return (
    <a
      href="https://github.com/H410M-H/syncbay"
      target="_blank"
      rel="noreferrer"
      aria-label={`Syncbay on GitHub — ${stars} stars`}
      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-mono font-bold text-slate-200 transition-colors hover:text-white"
      style={{
        background: "rgba(15, 15, 30, 0.14)",
        border: "1px solid rgba(255, 255, 255, 0.18)",
      }}
    >
      <span aria-hidden="true">★</span>
      <span>{stars.toLocaleString("en-US")}</span>
      <span className="text-slate-400">on GitHub</span>
    </a>
  );
}
