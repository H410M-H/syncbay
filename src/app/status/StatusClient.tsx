"use client";

import { trpc } from "@/lib/trpc-client";

function StatusBanner({ status }: { status: "operational" | "degraded" | "outage" }) {
  if (status === "operational") {
    return (
      <div className="rounded-lg border border-green-700 bg-green-950 px-6 py-4 flex items-center gap-3">
        <span className="h-3 w-3 rounded-full bg-green-400 shrink-0" />
        <span className="text-green-300 font-semibold text-lg">All systems operational</span>
      </div>
    );
  }
  if (status === "degraded") {
    return (
      <div className="rounded-lg border border-yellow-700 bg-yellow-950 px-6 py-4 flex items-center gap-3">
        <span className="h-3 w-3 rounded-full bg-yellow-400 shrink-0" />
        <span className="text-yellow-300 font-semibold text-lg">Degraded performance</span>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-red-700 bg-red-950 px-6 py-4 flex items-center gap-3">
      <span className="h-3 w-3 rounded-full bg-red-400 shrink-0" />
      <span className="text-red-300 font-semibold text-lg">Service outage</span>
    </div>
  );
}

function RunnerChip({ online }: { online: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${
        online
          ? "bg-green-900 text-green-300 border border-green-700"
          : "bg-red-900 text-red-300 border border-red-700"
      }`}
    >
      <span className={`h-2 w-2 rounded-full ${online ? "bg-green-400" : "bg-red-400"}`} />
      {online ? "Runner online" : "Runner offline"}
    </span>
  );
}

function formatRelative(isoString: string): string {
  const diff = Date.now() - new Date(isoString).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function StatusPageClient() {
  const { data, isLoading, error } = trpc.status.get.useQuery(undefined, {
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  return (
    <main className="min-h-screen bg-gray-950 text-gray-100">
      <div className="max-w-2xl mx-auto px-4 py-16">
        <div className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight mb-1">Syncbay Status</h1>
          {data && (
            <p className="text-gray-400 text-sm">
              Last checked:{" "}
              <time dateTime={data.checkedAt}>
                {new Date(data.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </time>
            </p>
          )}
        </div>

        {isLoading && (
          <div className="rounded-lg border border-gray-700 bg-gray-900 px-6 py-4 text-gray-400 animate-pulse">
            Loading status...
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-800 bg-red-950 px-6 py-4 text-red-300">
            Unable to fetch status. Please try again.
          </div>
        )}

        {data && (
          <div className="space-y-6">
            <StatusBanner status={data.status as "operational" | "degraded" | "outage"} />

            <div className="rounded-lg border border-gray-800 bg-gray-900 divide-y divide-gray-800">
              <div className="px-6 py-4 flex items-center justify-between">
                <span className="text-gray-300 font-medium">Build runner</span>
                <RunnerChip online={data.runnerOnline} />
              </div>

              <div className="px-6 py-4 flex items-center justify-between">
                <span className="text-gray-300 font-medium">7-day uptime</span>
                <span
                  className={`font-semibold tabular-nums ${
                    data.uptimePct7d >= 99 ? "text-green-400" : data.uptimePct7d >= 95 ? "text-yellow-400" : "text-red-400"
                  }`}
                >
                  {data.uptimePct7d.toFixed(1)}%
                </span>
              </div>
            </div>

            <section>
              <h2 className="text-lg font-semibold mb-3">Recent incidents</h2>
              {data.recentCrashes.length === 0 ? (
                <p className="text-gray-400 text-sm">No incidents in the last 24 hours.</p>
              ) : (
                <div className="rounded-lg border border-gray-800 bg-gray-900 overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-800">
                        <th className="px-4 py-3 text-left text-gray-400 font-medium">Time</th>
                        <th className="px-4 py-3 text-left text-gray-400 font-medium">Health failures</th>
                        <th className="px-4 py-3 text-left text-gray-400 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {data.recentCrashes.map((crash) => (
                        <tr key={crash.id}>
                          <td className="px-4 py-3 text-gray-300">
                            <time dateTime={crash.at} title={new Date(crash.at).toLocaleString()}>
                              {formatRelative(crash.at)}
                            </time>
                          </td>
                          <td className="px-4 py-3 text-gray-300 tabular-nums">{crash.failures}</td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium bg-red-900 text-red-300 border border-red-800">
                              Crashed
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
