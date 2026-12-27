"use client";

import React, { useEffect, useRef, useState } from "react";

/**
 * Simulated deploy walkthrough. This is a scripted illustration of the
 * steps a real deploy takes — nothing is built, no timings or metrics
 * are measured, and it is labelled as a simulation in the UI.
 */
const STEPS = [
  { cmd: "$ git push origin main", out: "Push received — Syncbay starts a deployment for web (production)." },
  { cmd: "→ Detect stack", out: "Next.js detected. No Dockerfile in the repo, so Syncbay generates one; your files are not overwritten." },
  { cmd: "→ Build image", out: "Dependencies installed and the app built on a runner host. Build logs stream to the dashboard." },
  { cmd: "→ Start new instance", out: "The new release starts next to the live one. The live version keeps serving traffic meanwhile." },
  { cmd: "→ Health check", out: "Syncbay probes /health, then /. The new instance has up to 120 seconds to become healthy." },
  { cmd: "→ Switch traffic", out: "Health check passed — traffic moves to the new release. If it had failed, the live version would have stayed up." },
  { cmd: "✓ Live", out: "Your service is reachable on its syncbay.app host, and on your custom domain if you added one." },
] as const;

export function DeployDemo() {
  const [shown, setShown] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!playing) return;
    timer.current = setInterval(() => {
      setShown((n) => {
        if (n >= STEPS.length) {
          setPlaying(false);
          return n;
        }
        return n + 1;
      });
    }, 900);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [playing]);

  const reset = () => {
    setPlaying(false);
    setShown(0);
  };

  return (
    <section aria-labelledby="deploy-demo-heading" className="relative py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto">
      <div className="text-center max-w-3xl mx-auto mb-10">
        <div
          className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-bold tracking-wider uppercase mb-4"
          style={{
            background: "rgba(6, 182, 212, 0.12)",
            border: "1px solid rgba(6, 182, 212, 0.35)",
            color: "#38bdf8",
          }}
        >
          <span>Simulated demo</span>
        </div>
        <h2 id="deploy-demo-heading" className="text-3xl sm:text-4xl md:text-5xl font-black text-white tracking-tight mb-4">
          What a Deploy Looks Like
        </h2>
        <p className="text-base sm:text-lg font-medium leading-relaxed" style={{ color: "#94a3b8" }}>
          A scripted walkthrough of the steps a real Syncbay deployment takes. Nothing here is built or
          measured — press play to step through it.
        </p>
      </div>

      <div
        className="rounded-3xl overflow-hidden"
        style={{
          background: "rgba(10, 10, 24, 0.14)",
          border: "1px solid rgba(6, 182, 212, 0.3)",
          backdropFilter: "blur(16px)",
          boxShadow: "0 20px 40px -15px rgba(0,0,0,0.8)",
        }}
      >
        <div
          className="flex items-center justify-between px-6 py-3"
          style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}
        >
          <span className="text-xs font-mono font-bold text-slate-300">deploy — simulated</span>
          <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400">
            Simulation · not a real deploy
          </span>
        </div>

        <div className="px-6 py-6 font-mono text-sm min-h-[280px]" aria-live="polite">
          {shown === 0 && (
            <p className="text-slate-400">
              $ <span className="text-slate-500">Press “Play simulation” to walk through a deploy, step by step.</span>
            </p>
          )}
          {STEPS.slice(0, shown).map((step) => (
            <div key={step.cmd} className="mb-4">
              <p className="font-bold text-cyan-300">{step.cmd}</p>
              <p className="text-slate-300 leading-relaxed">{step.out}</p>
            </div>
          ))}
          {shown >= STEPS.length && (
            <p className="text-slate-400">
              End of simulation. <a href="/auth/signin" className="text-cyan-400 font-bold hover:text-white">Deploy your own repo →</a>
            </p>
          )}
        </div>

        <div
          className="flex flex-wrap items-center gap-3 px-6 py-4"
          style={{ borderTop: "1px solid rgba(255,255,255,0.08)" }}
        >
          <button
            type="button"
            onClick={() => {
              if (shown >= STEPS.length) setShown(0);
              setPlaying((p) => !p);
            }}
            className="px-5 py-2.5 rounded-xl text-xs font-bold font-mono transition-all hover:scale-105"
            style={{ background: "linear-gradient(135deg, #06B6D4, #3B82F6)", color: "#050510" }}
          >
            {playing ? "Pause" : shown >= STEPS.length ? "Replay simulation" : shown > 0 ? "Resume" : "Play simulation"}
          </button>
          <button
            type="button"
            onClick={() => setShown((n) => Math.min(n + 1, STEPS.length))}
            disabled={shown >= STEPS.length}
            className="px-5 py-2.5 rounded-xl text-xs font-bold font-mono text-white transition-all disabled:opacity-40"
            style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.15)" }}
          >
            Next step
          </button>
          <button
            type="button"
            onClick={reset}
            className="px-5 py-2.5 rounded-xl text-xs font-bold font-mono text-slate-300 transition-all hover:text-white"
            style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.15)" }}
          >
            Reset
          </button>
          <span className="ml-auto text-xs font-mono text-slate-500">
            Step {Math.min(shown, STEPS.length)} of {STEPS.length}
          </span>
        </div>
      </div>
    </section>
  );
}
