/**
 * Stored lead intake for the enterprise contact form and plan waitlist.
 *
 * Storage note (deliberate, interim): there is no dedicated Lead model yet and
 * this slice avoids a Prisma migration, so leads are stored in the existing
 * `abuse_reports` table as category OTHER / priority 3 (lowest) with a
 * `[LEAD:<kind>]` description prefix staff can filter on in the admin queue.
 * A dedicated Lead model + staff inbox is the follow-up; the API contract
 * ({ accepted, reference }) does not change when storage moves.
 *
 * Spam guards mirror the abuse intake: honeypot, minimum time on form,
 * per-IP rate limit, and 24h de-duplication per email+kind+plan.
 */

import { z } from "zod";
import { db } from "@/lib/db";
import { resend, EMAIL_FROM } from "@/lib/email/resend";

export const leadSchema = z
  .object({
    kind: z.enum(["enterprise", "plan_waitlist"]),
    email: z.string().trim().email().max(200),
    company: z.string().trim().max(200).optional(),
    details: z.string().trim().max(5000).optional(),
    planKey: z.enum(["hobby", "pro", "max", "team", "enterprise"]).optional(),
    interval: z.enum(["monthly", "annual"]).optional(),
    workspaceId: z.string().trim().max(100).optional(),
    /** Honeypot: humans never fill it. */
    website: z.string().max(200).optional(),
    /** When the form was rendered (ms since epoch). */
    renderedAt: z.number().int().optional(),
  })
  .strict()
  .refine((v) => v.kind !== "plan_waitlist" || !!v.planKey, {
    message: "planKey is required for a plan waitlist lead",
  });

export type LeadInput = z.infer<typeof leadSchema>;

const WINDOW_MS = 60 * 60 * 1000;
const PER_IP_LIMIT = 10;
const hits = new Map<string, number[]>();

export function leadRateLimited(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.delete(hits.keys().next().value as string);
  return recent.length > PER_IP_LIMIT;
}

function leadUrl(input: LeadInput): string {
  return input.kind === "plan_waitlist"
    ? `syncbay://lead/plan_waitlist/${input.planKey}/${input.interval ?? "monthly"}`
    : "syncbay://lead/enterprise";
}

function leadDescription(input: LeadInput): string {
  const lines = [
    `[LEAD:${input.kind}]`,
    input.company ? `Company: ${input.company}` : null,
    input.planKey ? `Plan: ${input.planKey}${input.interval ? ` (${input.interval})` : ""}` : null,
    input.workspaceId ? `Workspace: ${input.workspaceId}` : null,
    input.details ? `\n${input.details}` : null,
  ].filter(Boolean);
  return lines.join("\n");
}

export type LeadResult = { status: "created" | "duplicate" | "ignored"; id?: string };

/**
 * Stores the lead. `verifiedWorkspaceId` is set by the route only after it has
 * confirmed the signed-in caller is a member of that workspace; an unverified
 * workspaceId from the body is recorded in the description but never linked.
 */
export async function submitLead(
  input: LeadInput,
  ip: string | null,
  verifiedWorkspaceId: string | null = null,
  now = Date.now()
): Promise<LeadResult> {
  if (input.website || (input.renderedAt && now - input.renderedAt < 2000)) {
    return { status: "ignored" };
  }

  const url = leadUrl(input);
  const duplicate = await db.abuseReport.findFirst({
    where: {
      url,
      reporterEmail: input.email.toLowerCase(),
      status: { in: ["OPEN", "IN_REVIEW"] },
      createdAt: { gte: new Date(now - 24 * WINDOW_MS) },
    },
    select: { id: true },
  });
  if (duplicate) return { status: "duplicate", id: duplicate.id };

  const lead = await db.abuseReport.create({
    data: {
      category: "OTHER",
      priority: 3,
      url,
      targetHost: null,
      serviceId: null,
      workspaceId: verifiedWorkspaceId,
      description: leadDescription(input),
      reporterEmail: input.email.toLowerCase(),
      reporterIp: ip,
    },
    select: { id: true },
  });

  // Best-effort staff notification when Resend is actually configured; the
  // stored row above is the source of truth, so a mail failure never loses
  // or rejects the lead.
  if (process.env.RESEND_API_KEY) {
    try {
      await resend.emails.send({
        from: EMAIL_FROM,
        to: process.env.LEAD_NOTIFY_EMAIL || "support@syncbay.app",
        replyTo: input.email,
        subject:
          input.kind === "plan_waitlist"
            ? `Plan waitlist: ${input.planKey} (${input.interval ?? "monthly"})`
            : `Enterprise lead: ${input.company || input.email}`,
        text: `${leadDescription(input)}\n\nReply to: ${input.email}\nReference: ${lead.id}`,
      });
    } catch (err) {
      console.error("[leads] notification email failed (lead stored):", (err as Error)?.message);
    }
  }

  return { status: "created", id: lead.id };
}
