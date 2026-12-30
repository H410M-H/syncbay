"use client";

/**
 * Direct prebuilt-tarball deploy route: /dashboard/services/<serviceId>/tarball
 * Exists so operators never have to hunt for a drawer/button inside the
 * project console; this URL is the documented route (docs/prebuilt-tarball.md).
 */
import { use } from "react";
import Link from "next/link";
import { trpc } from "@/lib/trpc-client";
import { TarballUpload } from "@/components/services/tarball-upload";

export default function ServiceTarballDeployPage(props: { params: Promise<{ id: string }> }) {
  const { id: serviceId } = use(props.params);
  const { data: service, isLoading, refetch } = trpc.service.byId.useQuery(
    { serviceId },
    { enabled: !!serviceId }
  );

  if (isLoading) return <p style={{ color: "var(--text-muted)" }}>Loading service…</p>;
  if (!service) {
    return (
      <div className="card" style={{ padding: "24px" }}>
        <h2>Service not found</h2>
        <p style={{ color: "var(--text-secondary)" }}>
          No service with id <code>{serviceId}</code>, or you don&apos;t have access to it.
        </p>
        <Link href="/dashboard" className="btn btn-primary" style={{ marginTop: "12px" }}>
          Back to dashboard
        </Link>
      </div>
    );
  }

  const projectId = service.environment?.project?.id;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div>
        <h1 style={{ fontSize: "1.5rem", margin: "0 0 4px" }}>Tarball deploy — {service.name}</h1>
        <p style={{ color: "var(--text-secondary)", margin: 0 }}>
          Service <code>{serviceId}</code> · source: {service.sourceType}
          {projectId ? (
            <>
              {" · "}
              <Link href={`/dashboard/projects/${projectId}?tab=services`}>Project console</Link>
            </>
          ) : null}
          {" · "}
          <Link href={`/dashboard/services/${serviceId}`}>Service page</Link>
        </p>
      </div>
      <TarballUpload serviceId={serviceId} onDeployed={() => void refetch()} />
    </div>
  );
}
