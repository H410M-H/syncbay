"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CreditPackKey } from "@/lib/billing/polar-products";
import { trpc } from "@/lib/trpc-client";

interface CreditTopUpModalProps {
  open: boolean;
  onClose: () => void;
  organizationId?: string;
  initialPack?: CreditPackKey;
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
  }).format(cents / 100);
}

export function CreditTopUpModal({
  open,
  onClose,
  organizationId,
  initialPack = "builder_25",
}: CreditTopUpModalProps) {
  const [selectedPack, setSelectedPack] = useState<CreditPackKey>(initialPack);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedPack(initialPack);
      setErrorMessage(null);
    }
  }, [open, initialPack]);

  const { data: packs, isLoading: isLoadingPacks, isError: packsFailed } =
    trpc.billing.getCreditPacks.useQuery(undefined, { enabled: open });

  const createCheckout = trpc.billing.createTopUpCheckout.useMutation({
    onSuccess: ({ checkoutUrl }) => {
      window.location.href = checkoutUrl;
    },
    onError: (err) => {
      setErrorMessage(err.message || "Unable to start Polar checkout.");
    },
  });

  if (!open) return null;

  const availablePack = packs?.find((pack) => pack.key === selectedPack && pack.available)
    ?? packs?.find((pack) => pack.available);

  const handleCheckout = () => {
    if (!availablePack || createCheckout.isPending) return;
    setErrorMessage(null);
    createCheckout.mutate({
      packKey: availablePack.key,
      organizationId,
    });
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "grid",
        placeItems: "center",
        padding: "20px",
        background: "rgba(0, 0, 0, 0.78)",
        backdropFilter: "blur(6px)",
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="credit-top-up-title"
      onClick={() => {
        if (!createCheckout.isPending) onClose();
      }}
    >
      <div
        className="card"
        style={{
          width: "100%",
          maxWidth: "680px",
          background: "var(--bg-elevated, #09090b)",
          border: "1px solid var(--border-emphasis, #27272a)",
          borderRadius: "16px",
          padding: "24px",
          color: "var(--text-primary, #f4f4f5)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.55)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: "16px",
          }}
        >
          <div>
            <h2
              id="credit-top-up-title"
              style={{ margin: 0, fontSize: "1.25rem", fontWeight: 700 }}
            >
              Top Up Compute Credits
            </h2>
            <p
              style={{
                margin: "6px 0 0",
                fontSize: "0.875rem",
                color: "var(--text-secondary, #a1a1aa)",
              }}
            >
              Prepaid credits apply automatically to container deployments,
              runner build minutes, and edge bandwidth.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={createCheckout.isPending}
            className="btn btn-ghost btn-sm"
            aria-label="Close modal"
          >
            ✕
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: "12px",
            marginTop: "20px",
          }}
        >
          {isLoadingPacks && (
            <div
              style={{
                gridColumn: "1 / -1",
                padding: "32px 0",
                textAlign: "center",
                fontSize: "0.875rem",
                color: "var(--text-muted, #71717a)",
              }}
            >
              Loading credit packs…
            </div>
          )}

          {packs?.map((pack) => {
            const isSelected = availablePack?.key === pack.key;
            return (
              <button
                key={pack.key}
                type="button"
                onClick={() => setSelectedPack(pack.key)}
                disabled={createCheckout.isPending || !pack.available}
                aria-pressed={isSelected}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  textAlign: "left",
                  padding: "16px",
                  borderRadius: "12px",
                  cursor: createCheckout.isPending ? "not-allowed" : "pointer",
                  border: isSelected
                    ? "1.5px solid #10b981"
                    : "1px solid var(--border-default, #27272a)",
                  background: isSelected
                    ? "rgba(16, 185, 129, 0.1)"
                    : "var(--bg-overlay, rgba(24, 24, 27, 0.7))",
                  color: "inherit",
                  transition: "border-color 150ms ease, background 150ms ease",
                }}
              >
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    }}
                  >
                    <span
                      style={{
                        fontSize: "0.7rem",
                        fontWeight: 700,
                        textTransform: "uppercase",
                        letterSpacing: "0.06em",
                        color: "var(--text-secondary, #a1a1aa)",
                      }}
                    >
                      {pack.name.replace(" Compute Pack", "")}
                    </span>
                    {pack.bonusPercent > 0 && (
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: "999px",
                          fontSize: "0.7rem",
                          fontWeight: 700,
                          background: "rgba(16, 185, 129, 0.18)",
                          color: "#6ee7b7",
                        }}
                      >
                        +{pack.bonusPercent}% Bonus
                      </span>
                    )}
                  </div>

                  <div
                    style={{
                      marginTop: "12px",
                      fontSize: "1.65rem",
                      fontWeight: 800,
                      letterSpacing: "-0.02em",
                    }}
                  >
                    {formatUsd(pack.priceCents)}
                  </div>

                  <div
                    style={{
                      marginTop: "4px",
                      fontSize: "0.875rem",
                      fontWeight: 600,
                      color: "var(--text-primary, #e4e4e7)",
                    }}
                  >
                    {pack.totalCredits.toLocaleString()} credits
                  </div>

                  {!pack.available && <p style={{ fontSize: "0.75rem" }}>Temporarily unavailable</p>}
                  <p
                    style={{
                      margin: "8px 0 0",
                      fontSize: "0.75rem",
                      lineHeight: 1.45,
                      color: "var(--text-muted, #a1a1aa)",
                    }}
                  >
                    {pack.bonusCredits > 0
                      ? `${pack.baseCredits.toLocaleString()} base + ${pack.bonusCredits.toLocaleString()} bonus`
                      : "100 credits per $1.00"}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {!isLoadingPacks && (packsFailed || !availablePack) && (
          <p role="status">
            {packsFailed
              ? "Unable to load credit packs. Please close this dialog and try again."
              : "Credit top-ups are temporarily unavailable. Please contact support."}
          </p>
        )}

        {errorMessage && (
          <div
            style={{
              marginTop: "16px",
              padding: "10px 12px",
              borderRadius: "8px",
              border: "1px solid rgba(239, 68, 68, 0.35)",
              background: "rgba(239, 68, 68, 0.1)",
              color: "#fca5a5",
              fontSize: "0.8125rem",
            }}
          >
            {errorMessage}
          </div>
        )}

        <div
          style={{
            marginTop: "20px",
            paddingTop: "16px",
            borderTop: "1px solid var(--border-subtle, #27272a)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <span
            style={{
              fontSize: "0.75rem",
              color: "var(--text-muted, #71717a)",
            }}
          >
            Checkout via Polar.sh ·{" "}
            <Link
              href="/terms"
              target="_blank"
              style={{ color: "var(--text-secondary, #a1a1aa)", textDecoration: "underline" }}
            >
              Terms
            </Link>{" "}
            &amp;{" "}
            <Link
              href="/refunds"
              target="_blank"
              style={{ color: "var(--text-secondary, #a1a1aa)", textDecoration: "underline" }}
            >
              Refund Policy
            </Link>
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={onClose}
              disabled={createCheckout.isPending}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCheckout}
              disabled={createCheckout.isPending || isLoadingPacks || !availablePack}
              className="btn btn-primary btn-sm"
            >
              {createCheckout.isPending
                ? "Redirecting to Polar…"
                : "Continue to Checkout"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
