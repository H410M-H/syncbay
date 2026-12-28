/**
 * Staged runner HMAC key rotation (super-admin only, see
 * /api/v1/admin/runner-key). The incoming secret is generated here, shown
 * once to the staging super admin, and never stored or logged — only its
 * SHA-256 fingerprint is persisted.
 *
 * Flow (dual-accept, no 401 window):
 *  1. Stage: generate `sbr_ak_…`, record fingerprint (STAGED).
 *  2. Operator sets RUNNER_SECRET_NEXT=<new> on the runner host and the
 *     control plane, redeploys/restarts both. Both sides now accept
 *     current + next for verification; signing still uses current.
 *  3. Verify: control plane probes the runner signed with the NEXT secret;
 *     the runner reports the slot+fingerprint it matched (VERIFIED).
 *  4. Operator swaps env on both sides: RUNNER_SECRET=<new>,
 *     RUNNER_SECRET_PREVIOUS=<old>, removes RUNNER_SECRET_NEXT, redeploys.
 *  5. Activate: probe signed with the current secret must match the staged
 *     fingerprint as slot "current" (ACTIVATED). Then remove
 *     RUNNER_SECRET_PREVIOUS everywhere and redeploy to retire the old key.
 */
import { db } from "@/lib/db";
import { readRunnerSecret } from "./runner-secret";
import { generateRunnerKey, runnerKeyFingerprint } from "./runner-key-fingerprint";
import { getRunnerBaseUrl, runnerFetch } from "@/lib/runner-client";


export async function stageRunnerKeyRotation(createdById: string) {
  const secret = generateRunnerKey();
  const fingerprint = runnerKeyFingerprint(secret);
  // One live rotation at a time: cancel any unfinished predecessor.
  await db.runnerKeyRotation.updateMany({
    where: { status: { in: ["STAGED", "VERIFIED"] } },
    data: { status: "CANCELLED", cancelledAt: new Date() },
  });
  const rotation = await db.runnerKeyRotation.create({
    data: { fingerprint, status: "STAGED", createdById },
  });
  return { rotation, secret };
}

export async function latestRunnerKeyRotation() {
  return db.runnerKeyRotation.findFirst({ orderBy: { createdAt: "desc" } });
}

interface ProbeResult {
  ok: boolean;
  slot?: string;
  fingerprint?: string;
  error?: string;
}

/** Ask the runner which secret slot a signature made with `secret` matches. */
export async function probeRunnerKey(secret: string): Promise<ProbeResult> {
  if (!getRunnerBaseUrl()) return { ok: false, error: "RUNNER_URL is not configured" };
  try {
    const res = await runnerFetch("/api/auth/verify-key", {
      method: "POST",
      body: {},
      secret,
      timeoutMs: 15000,
    });
    const data = (await res.json().catch(() => ({}))) as ProbeResult;
    if (!res.ok) {
      return { ok: false, error: data.error || `Runner rejected the probe (HTTP ${res.status}). Is the secret deployed on the runner host and the runner restarted?` };
    }
    return data;
  } catch (err) {
    return { ok: false, error: `Runner unreachable: ${(err as Error).message}` };
  }
}

export async function verifyStagedRotation() {
  const rotation = await latestRunnerKeyRotation();
  if (!rotation || !["STAGED", "VERIFIED"].includes(rotation.status)) {
    return { ok: false as const, error: "No staged rotation to verify. Stage a new key first." };
  }
  const next = process.env.RUNNER_SECRET_NEXT;
  if (!next) {
    return { ok: false as const, error: "RUNNER_SECRET_NEXT is not set on the control plane. Deploy the staged secret as RUNNER_SECRET_NEXT on both sides first." };
  }
  if (runnerKeyFingerprint(next) !== rotation.fingerprint) {
    return { ok: false as const, error: "RUNNER_SECRET_NEXT on the control plane does not match the staged key fingerprint." };
  }
  const probe = await probeRunnerKey(next);
  if (!probe.ok) return { ok: false as const, error: probe.error || "Runner probe failed" };
  if (probe.fingerprint !== rotation.fingerprint) {
    return { ok: false as const, error: "Runner matched a different key than the staged fingerprint." };
  }
  const updated = await db.runnerKeyRotation.update({
    where: { id: rotation.id },
    data: { status: "VERIFIED", verifiedAt: new Date(), verifiedSlot: probe.slot || "next" },
  });
  return { ok: true as const, rotation: updated, slot: probe.slot };
}

export async function activateRotation() {
  const rotation = await latestRunnerKeyRotation();
  if (!rotation || rotation.status !== "VERIFIED") {
    return { ok: false as const, error: "Rotation is not VERIFIED yet. Verify the staged key against the runner before activating." };
  }
  const current = readRunnerSecret();
  if (!current || runnerKeyFingerprint(current) !== rotation.fingerprint) {
    return { ok: false as const, error: "The control plane's current secret is not the staged key yet. Swap env (RUNNER_SECRET=<new>, RUNNER_SECRET_PREVIOUS=<old>, remove RUNNER_SECRET_NEXT) on both sides and redeploy first." };
  }
  const probe = await probeRunnerKey(current);
  if (!probe.ok) return { ok: false as const, error: probe.error || "Runner probe failed" };
  if (probe.fingerprint !== rotation.fingerprint || probe.slot !== "current") {
    return { ok: false as const, error: `Runner matched slot "${probe.slot || "unknown"}", not "current". Swap the runner host env and restart it first.` };
  }
  const updated = await db.runnerKeyRotation.update({
    where: { id: rotation.id },
    data: { status: "ACTIVATED", activatedAt: new Date() },
  });
  return { ok: true as const, rotation: updated };
}

export async function cancelRotation() {
  const rotation = await latestRunnerKeyRotation();
  if (!rotation || !["STAGED", "VERIFIED"].includes(rotation.status)) {
    return { ok: false as const, error: "No staged rotation to cancel." };
  }
  const updated = await db.runnerKeyRotation.update({
    where: { id: rotation.id },
    data: { status: "CANCELLED", cancelledAt: new Date() },
  });
  return { ok: true as const, rotation: updated };
}
