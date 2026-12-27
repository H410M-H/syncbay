"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LandingNav } from "@/components/marketing/landing-nav";
import { LandingFooter } from "@/components/marketing/landing-footer";
import type { ComponentState, PublicStatus } from "@/lib/public-status";

const STATE_LABEL: Record<ComponentState, string> = {
  operational: "Operational",
  degraded: "Degraded",
  outage: "Outage",
  unknown: "Unknown",
  not_monitored: "Not independently monitored",
};

const STATE_STYLE: Record<ComponentState, { dot: string; text: string; border: string; bg: string }> = {
  operational: { dot: "#34d399", text: "#6ee7b7", border: "rgba(16,185,129,0.4)", bg: "rgba(16,185,129,0.08)" },
  degraded: { dot: "#fbbf24", text: "#fcd34d", border: "rgba(245,158,11,0.4)", bg: "rgba(245,158,11,0.08)" },
  outage: { dot: "#f87171", text: "#fca5a5", border: "rgba(239,68,68,0.45)", bg: "rgba(239,68,68,0.08)" },
  unknown: { dot: "#a1a1aa", text: "#d4d4d8", border: "rgba(161,161,170,0.35)", bg: "rgba(161,161,170,0.06)" },
  not_monitored: { dot: "#71717a", text: "#a1a1aa", border: "rgba(113,113,122,0.35)", bg: "transparent" },
};

const BANNER: Record<PublicStatus["overall"], { text: string; state: ComponentState }> = {
  operational: { text: "Monitored systems are operational", state: "operational" },
  partial: { text: "Monitored systems operational — some checks unavailable", state: "unknown" },
  degraded: { text: "Degraded performance in a monitored system", state: "degraded" },
  outage: { text: "Outage in a monitored system", state: "outage" },
};

function formatChecked(iso: string): string {
  return new Date(iso).toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function StatusPageClient() {
  const [data, setData] = useState<PublicStatus | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [stale, setStale] = useState(false);
  const dataRef = useRef<PublicStatus | null>(null);

  const refresh = useCallback((signal?: AbortSignal) => {
    fetch("/api/status", { signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`status ${res.status}`);
        return (await res.json()) as PublicStatus;
      })
      .then((json) => {
        dataRef.current = json;
        setData(json);
        setLoadError(false);
        setStale(false);
      })
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (dataRef.current) setStale(true);
        else setLoadError(true);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    const timer = setInterval(() => refresh(), 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [refresh]);

  const banner = data ? BANNER[data.overall] : null;
  const bannerStyle = banner ? STATE_STYLE[banner.state] : null;

  return (
    <main id="main-content" className="min-h-screen text-gray-100" style={{ background: "#050510" }}>
      <LandingNav />

      <div className="max-w-3xl mx-auto px-4 py-14">
        <p className="font-mono text-xs uppercase tracking-[0.25em]" style={{ color: "#38bdf8" }}>
          Platform status
        </p>
        <h1 className="text-4xl font-bold tracking-tight mt-2 mb-3">Syncbay status</h1>
        <p className="text-slate-400 leading-relaxed">
          Live checks of the systems we can measure from the control plane, refreshed every
          minute.
          {data && (
            <>
              {" "}Last checked{" "}
              <time dateTime={data.checkedAt}>{formatChecked(data.checkedAt)}</time>.
            </>
          )}
        </p>

        <div className="mt-8 space-y-6">
          {!data && !loadError && (
            <div
              className="rounded-xl px-6 py-5 text-slate-400 animate-pulse"
              style={{ background: "rgba(18,18,36,0.7)", border: "1px solid rgba(6,182,212,0.25)" }}
            >
              Loading status…
            </div>
          )}

          {loadError && !data && (
            <div
              className="rounded-xl px-6 py-5"
              style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.45)", color: "#fca5a5" }}
            >
              Couldn&apos;t load status. This can happen if the control plane itself is
              unreachable — try again in a minute, check our external status page at{" "}
              <a
                href="https://syncbay.instatus.com"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                syncbay.instatus.com
              </a>
              , or email{" "}
              <a href="mailto:support@syncbay.app" className="underline">support@syncbay.app</a>.
            </div>
          )}

          {data && banner && bannerStyle && (
            <>
              <div
                className="rounded-xl px-6 py-5 flex items-center gap-3"
                style={{ background: bannerStyle.bg, border: `1px solid ${bannerStyle.border}` }}
                role="status"
              >
                <span
                  className="h-3 w-3 rounded-full shrink-0"
                  style={{ background: bannerStyle.dot, boxShadow: `0 0 10px ${bannerStyle.dot}` }}
                />
                <span className="font-semibold text-lg" style={{ color: bannerStyle.text }}>
                  {banner.text}
                </span>
              </div>

              {stale && (
                <p className="text-sm" style={{ color: "#fcd34d" }}>
                  Couldn&apos;t refresh — showing the last successful check from{" "}
                  {formatChecked(data.checkedAt)}.
                </p>
              )}

              <div
                className="rounded-xl overflow-hidden"
                style={{ background: "rgba(18,18,36,0.7)", border: "1px solid rgba(6,182,212,0.25)" }}
              >
                {data.components.map((component, i) => {
                  const style = STATE_STYLE[component.state];
                  return (
                    <div
                      key={component.id}
                      className="px-6 py-4"
                      style={i > 0 ? { borderTop: "1px solid rgba(148,163,184,0.12)" } : undefined}
                    >
                      <div className="flex items-center justify-between gap-4">
                        <span className="font-medium text-slate-200">{component.label}</span>
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap"
                          style={{ background: style.bg, border: `1px solid ${style.border}`, color: style.text }}
                        >
                          <span className="h-2 w-2 rounded-full" style={{ background: style.dot }} />
                          {STATE_LABEL[component.state]}
                        </span>
                      </div>
                      <p className="text-sm text-slate-400 mt-1 leading-relaxed">
                        {component.detail}
                        {component.id === "cloudflare-edge" && (
                          <>
                            {" "}
                            <a
                              href="https://www.cloudflarestatus.com"
                              target="_blank"
                              rel="noreferrer"
                              className="underline hover:text-white"
                            >
                              cloudflarestatus.com
                            </a>
                          </>
                        )}
                      </p>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <section
            className="rounded-xl px-6 py-5"
            style={{ background: "rgba(18,18,36,0.7)", border: "1px solid rgba(6,182,212,0.25)" }}
          >
            <h2 className="font-semibold text-lg mb-2">What this page does and doesn&apos;t show</h2>
            <p className="text-sm text-slate-400 leading-relaxed">
              This page reports checks we run ourselves, at the moment you load it. It is
              hosted on the same control plane it describes, so a total control-plane outage
              may prevent it from loading at all. We don&apos;t publish an uptime percentage
              or incident history: we don&apos;t yet record probe history in a form that
              would make those numbers honest, and we&apos;d rather show less than invent
              precision. Rows marked &ldquo;Not independently monitored&rdquo; are exactly
              that — no continuous check runs for them, so they never show green.
            </p>
            <p className="text-sm text-slate-400 leading-relaxed mt-3">
              Because this page runs on the control plane it describes, we also keep an
              external status page, hosted separately, at{" "}
              <a
                href={data?.externalStatusUrl ?? "https://syncbay.instatus.com"}
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-white"
              >
                syncbay.instatus.com
              </a>
              . It is our interim external page while native status is built; incident
              updates, if any, are posted there by hand.
            </p>
            <p className="text-sm text-slate-400 leading-relaxed mt-3">
              Something wrong that isn&apos;t shown here? Email{" "}
              <a href="mailto:support@syncbay.app" className="underline hover:text-white">
                support@syncbay.app
              </a>{" "}
              with your project name and what you&apos;re seeing.
            </p>
          </section>
        </div>
      </div>

      <LandingFooter />
    </main>
  );
}
