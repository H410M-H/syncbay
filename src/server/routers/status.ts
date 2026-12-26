import { createTRPCRouter, publicProcedure } from "@/server/trpc";
import { getPublicStatus } from "@/lib/public-status";

/**
 * Deprecated delegate: the status page now reads GET /api/status.
 * Kept for one release so unknown consumers of status.get keep working;
 * returns the same honest, allowlisted payload (no uptime %, no incidents).
 */
export const statusRouter = createTRPCRouter({
  get: publicProcedure.query(async () => getPublicStatus()),
});
