import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import {
  MIGRATION_MAX_BYTES,
  MigrationImportError,
  parseMigrationInput,
  redactPlanForDisplay,
} from "@/lib/migration/importers";

export const dynamic = "force-dynamic";

const previewSchema = z
  .object({
    /** Raw export text: .env, Docker Compose, or Railway/Render/Heroku JSON. */
    input: z.string().min(1).max(MIGRATION_MAX_BYTES),
    hint: z.enum(["env", "docker-compose", "railway", "render", "heroku", "json"]).optional(),
  })
  .strict();

/**
 * Migration importer preview: parses an export from another platform into a
 * normalized plan and returns it with every env value redacted. Signed-in
 * only (exports routinely contain secrets, even though values are never
 * echoed back or logged). This is preview only — it creates nothing; the
 * apply/execution step is tracked separately in ROADMAP Phase A.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions).catch(() => null);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return NextResponse.json({ error: "Sign in to preview a migration import." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide the export text as `input` (256 KiB max), with an optional platform `hint`." },
      { status: 400 }
    );
  }

  try {
    const plan = redactPlanForDisplay(parseMigrationInput(parsed.data.input, parsed.data.hint));
    return NextResponse.json({ plan, applied: false });
  } catch (err) {
    if (err instanceof MigrationImportError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    console.error("[migration/preview] failed:", (err as Error)?.message);
    return NextResponse.json({ error: "Could not parse that export." }, { status: 500 });
  }
}
