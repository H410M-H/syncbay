import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto/env-encryption";
import { requireService, apiError } from "@/lib/api/service-access";

export const dynamic = "force-dynamic";

/** List env var NAMES only — values are never returned over the token API. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id);
    if ("error" in r) return r.error;
    const vars = await db.environmentVariable.findMany({ where: { serviceId: id }, orderBy: { key: "asc" } });
    return NextResponse.json({ serviceId: id, variables: vars.map((v) => ({ key: v.key, isSecret: v.isSecret, updatedAt: v.updatedAt })) });
  } catch (err: any) { return apiError(err); }
}

/** Upsert one or many: {key,value,isSecret?} or {variables:{KEY:value}} — FULL_ACCESS. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const body = await req.json();
    const entries: [string, string][] = body.variables
      ? Object.entries(body.variables)
      : body.key ? [[String(body.key), String(body.value ?? "")]] : [];
    if (!entries.length) return NextResponse.json({ error: "Provide {key,value} or {variables:{KEY:value}}" }, { status: 400 });
    for (const [key, value] of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key.length > 256) return NextResponse.json({ error: `Invalid env key: ${key}` }, { status: 400 });
      const existing = await db.environmentVariable.findFirst({ where: { serviceId: id, key } });
      const data = { value: encrypt(value), isSecret: body.isSecret !== false, isReference: value.includes("${{") };
      if (existing) await db.environmentVariable.update({ where: { id: existing.id }, data });
      else await db.environmentVariable.create({ data: { serviceId: id, key, ...data } });
    }
    return NextResponse.json({ serviceId: id, set: entries.map(([k]) => k) });
  } catch (err: any) { return apiError(err); }
}

/** DELETE ?key=NAME — FULL_ACCESS. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const key = new URL(req.url).searchParams.get("key");
    if (!key) return NextResponse.json({ error: "Missing ?key=" }, { status: 400 });
    const deleted = await db.environmentVariable.deleteMany({ where: { serviceId: id, key } });
    if (!deleted.count) return NextResponse.json({ error: "Variable not found" }, { status: 404 });
    return NextResponse.json({ serviceId: id, deleted: key });
  } catch (err: any) { return apiError(err); }
}
