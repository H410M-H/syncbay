/**
 * Polar top-ups grant credits via CreditTransaction rows and never create
 * Invoice rows, so an invoices list built only from `invoices` shows 0 after
 * a successful Polar checkout. Merge both sources for display: Polar
 * transactions appear as PAID top-up receipts (VOID when refunded).
 */
export interface InvoiceLike {
  id: string;
  createdAt: Date;
  [key: string]: unknown;
}
export interface CreditTransactionLike {
  id: string;
  kind?: string | null;
  polarOrderId: string | null;
  packKey: string | null;
  planKey?: string | null;
  amountCents: number;
  creditsAdded: number;
  status: string;
  createdAt: Date;
}

export function polarTransactionToInvoiceRow(tx: CreditTransactionLike) {
  const refunded = tx.status === "REFUNDED";
  const partiallyRefunded = tx.status === "PARTIALLY_REFUNDED";
  return {
    id: tx.id,
    kind: "TOP_UP" as const,
    source: "POLAR" as const,
    description:
      tx.kind === "PLAN_INCLUDED"
        ? `Plan included credits — ${tx.creditsAdded.toLocaleString()} credits (${tx.planKey ?? "plan"})`
        : `Polar credit top-up — ${tx.creditsAdded.toLocaleString()} credits (${tx.packKey ?? "pack"})`,
    polarOrderId: tx.polarOrderId,
    creditsAdded: tx.creditsAdded,
    amountCents: tx.amountCents,
    infraCostCents: 0,
    creditAppliedCents: 0,
    status: refunded ? ("VOID" as const) : ("PAID" as const),
    periodStart: tx.createdAt,
    periodEnd: tx.createdAt,
    paidAt: refunded ? null : tx.createdAt,
    pdfUrl: null,
    stripeInvoiceId: null,
    stripePaymentIntentId: null,
    failureMessage: refunded ? "Refunded via Polar" : partiallyRefunded ? "Partially refunded via Polar" : null,
    createdAt: tx.createdAt,
  };
}

export function mergeInvoiceDisplayRows<T extends InvoiceLike>(
  invoices: T[],
  transactions: CreditTransactionLike[]
) {
  const rows = [
    ...invoices.map((inv) => ({ ...inv, source: (inv as { source?: string }).source ?? "INVOICE" })),
    ...transactions.map(polarTransactionToInvoiceRow),
  ];
  return rows.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
}
