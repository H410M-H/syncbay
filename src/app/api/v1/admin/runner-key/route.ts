/**
 * Staged runner HMAC key rotation — SUPER_ADMIN session only.
 * GET: latest rotation status (fingerprint only, never a secret).
 * POST {action: "stage"|"verify"|"activate"|"cancel"}.
 * "stage" returns the new secret exactly once in this response; it is not
 * stored or logged anywhere. Every action writes a staff audit event.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getStaffIdentity, recordStaffEvent } from "@/lib/admin/staff";
import {
  stageRunnerKeyRotation,
  latestRunnerKeyRotation,
  verifyStagedRotation,
  activateRotation,
  cancelRotation,
} from "@/lib/orchestrator/runner-key-rotation";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

async function requireSuperAdmin() {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  const staff = userId ? await getStaffIdentity(userId) : null;
  return staff?.role === "SUPER_ADMIN" ? staff : null;
}

function publicRotation(r: Awaited<ReturnType<typeof latestRunnerKeyRotation>>) {
  if (!r) return null;
  return {
    id: r.id,
    fingerprint: r.fingerprint,
    status: r.status,
    verifiedSlot: r.verifiedSlot,
    createdAt: r.createdAt,
    verifiedAt: r.verifiedAt,
    activatedAt: r.activatedAt,
    cancelledAt: r.cancelledAt,
  };
}

export async function GET() {
  const staff = await requireSuperAdmin();
  if (!staff) return NextResponse.json({ ok: false, error: "Super admin only" }, { status: 403, headers: NO_STORE });
  const rotation = await latestRunnerKeyRotation();
  return NextResponse.json(
    {
      ok: true,
      rotation: publicRotation(rotation),
      env: {
        nextConfigured: Boolean(process.env.RUNNER_SECRET_NEXT),
        previousConfigured: Boolean(process.env.RUNNER_SECRET_PREVIOUS),
      },
    },
    { headers: NO_STORE }
  );
}

export async function POST(req: Request) {
  const staff = await requireSuperAdmin();
  if (!staff) return NextResponse.json({ ok: false, error: "Super admin only" }, { status: 403, headers: NO_STORE });
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  const action = body.action;
  const audit = (outcome: "ALLOWED" | "FAILED", targetId?: string) =>
    recordStaffEvent(
      { userId: staff.userId, role: staff.role },
      { action: `runner_key.${action}`, outcome, targetType: "runner_key_rotation", targetId }
    );

  try {
    if (action === "stage") {
      const { rotation, secret } = await stageRunnerKeyRotation(staff.userId);
      await audit("ALLOWED", rotation.id);
      return NextResponse.json(
        {
          ok: true,
          rotation: publicRotation(rotation),
          secret,
          nextSteps:
            "Shown once — copy it now. Set RUNNER_SECRET_NEXT to this value on the runner host and the control plane (Vercel), redeploy/restart both, then Verify.",
        },
        { headers: NO_STORE }
      );
    }
    if (action === "verify" || action === "activate" || action === "cancel") {
      const result =
        action === "verify" ? await verifyStagedRotation() : action === "activate" ? await activateRotation() : await cancelRotation();
      await audit(result.ok ? "ALLOWED" : "FAILED", result.ok ? result.rotation.id : undefined);
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 409, headers: NO_STORE });
      return NextResponse.json({ ok: true, rotation: publicRotation(result.rotation) }, { headers: NO_STORE });
    }
    return NextResponse.json({ ok: false, error: "action must be stage, verify, activate or cancel" }, { status: 400, headers: NO_STORE });
  } catch (err) {
    await audit("FAILED");
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500, headers: NO_STORE });
  }
}
