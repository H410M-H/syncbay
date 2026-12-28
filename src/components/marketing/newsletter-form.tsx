"use client";

import React, { useState } from "react";
import type { NewsletterSource } from "@/lib/newsletter-core";

type FormState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success" }
  | { kind: "error"; message: string };

/**
 * Real newsletter signup: POSTs to /api/newsletter, which stores the
 * address in the control-plane database for product update emails.
 */
export function NewsletterForm({ source }: { source: NewsletterSource }) {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const inputId = `newsletter-email-${source}`;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (state.kind === "submitting") return;
    setState({ kind: "submitting" });
    try {
      const res = await fetch("/api/newsletter", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), source, website }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setState({
          kind: "error",
          message:
            data?.error ||
            "Could not save your subscription. Try again, or email support@syncbay.app.",
        });
        return;
      }
      setState({ kind: "success" });
      setEmail("");
    } catch {
      setState({
        kind: "error",
        message:
          "Could not reach the server. Try again, or email support@syncbay.app.",
      });
    }
  };

  if (state.kind === "success") {
    return (
      <p
        role="status"
        className="text-xs font-bold leading-relaxed"
        style={{ color: "#34d399" }}
      >
        You&apos;re on the list — we&apos;ll email Syncbay product updates to
        that address. Every update includes an unsubscribe link.
      </p>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={inputId} className="block text-xs font-bold text-white mb-2">
        Get updates by email
      </label>
      <div className="flex flex-col sm:flex-row gap-3">
        <input
          id={inputId}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
          disabled={state.kind === "submitting"}
          className="flex-1 px-4 py-3 rounded-xl text-xs font-medium text-white placeholder:text-slate-500 outline-none focus:border-cyan-400 disabled:opacity-60"
          style={{
            background: "rgba(8, 8, 18, 0.14)",
            border: "1px solid rgba(255, 255, 255, 0.15)",
          }}
        />
        {/* Honeypot: hidden from humans, filled by bots. */}
        <input
          type="text"
          name="website"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="hidden"
        />
        <button
          type="submit"
          disabled={state.kind === "submitting"}
          className="px-6 py-3 rounded-xl text-xs font-bold font-mono text-center transition-all duration-200 hover:scale-105 whitespace-nowrap disabled:opacity-60 disabled:hover:scale-100"
          style={{
            background: "rgba(8, 8, 18, 0.14)",
            border: "1px solid rgba(6, 182, 212, 0.5)",
            color: "#38bdf8",
          }}
        >
          {state.kind === "submitting" ? "Subscribing…" : "Subscribe"}
        </button>
      </div>
      {state.kind === "error" ? (
        <p role="alert" className="text-[11px] font-bold mt-2 leading-relaxed" style={{ color: "#f87171" }}>
          {state.message}
        </p>
      ) : (
        <p className="text-[11px] text-slate-400 font-medium mt-2 leading-relaxed">
          Product updates only, stored on Syncbay — no spam, and every update
          includes an unsubscribe link.
        </p>
      )}
    </form>
  );
}
