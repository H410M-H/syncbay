/**
 * Query Studio via the runner for runner-local Postgres databases.
 * Stored connection URLs for runner DBs use a loopback host (127.0.0.1:<port>
 * published on the runner only), so the control plane cannot dial them.
 * These helpers route SQL through the signed runner endpoint instead, which
 * executes host-locally via `docker exec psql`. External (non-loopback)
 * databases keep the direct engine path.
 */
import { runnerFetch, getRunnerBaseUrl } from "@/lib/runner-client";
import {
  detectDestructiveSql, QUERY_TIMEOUT_MS, QUERY_ROW_LIMIT,
  type QueryOptions, type QueryResult, type TableSchema,
} from "@/lib/query-studio/engine";

export function isLoopbackConnectionUrl(connectionUrl: string): boolean {
  try {
    const host = new URL(connectionUrl).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function shouldUseRunnerQuery(provider: string, connectionUrl: string): boolean {
  return provider === "POSTGRES" && isLoopbackConnectionUrl(connectionUrl) && Boolean(getRunnerBaseUrl());
}

async function runnerQuery(databaseId: string, body: Record<string, unknown>): Promise<any> {
  const res = await runnerFetch(`/api/databases/${databaseId}/query`, {
    method: "POST", body, timeoutMs: 60_000,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Runner query failed (HTTP ${res.status})`);
  return data;
}

const READ_RE = /^\s*(SELECT|WITH|VALUES|TABLE|SHOW|EXPLAIN)\b/i;

export async function executeQueryViaRunner(
  databaseId: string, rawQuery: string, options: QueryOptions = {}
): Promise<QueryResult> {
  const query = (rawQuery || "").trim();
  if (!query) throw new Error("Query is empty");
  const mode = options.mode || "read";
  const safeMode = options.safeMode ?? true;
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? QUERY_TIMEOUT_MS, 100), QUERY_TIMEOUT_MS);
  const rowLimit = Math.min(Math.max(options.rowLimit ?? QUERY_ROW_LIMIT, 1), QUERY_ROW_LIMIT);
  const destructive = detectDestructiveSql(query);
  if (destructive.isDestructive && safeMode) {
    throw new Error(`Safe Mode Block: ${destructive.reason}. Disable Safe Mode to execute destructive queries.`);
  }
  if (mode === "read" && !READ_RE.test(query)) {
    throw new Error("Read mode runs SELECT, WITH, VALUES, TABLE, SHOW and EXPLAIN only. Switch to write mode (OWNER/ADMIN) for other statements.");
  }
  const body = query.replace(/;\s*$/, "");
  const capped = /^(SELECT|WITH|VALUES|TABLE)\b/i.test(body) && !body.includes(";")
    ? `SELECT * FROM (${body}) AS sb_query_studio LIMIT ${rowLimit + 1}` : body;
  const data = await runnerQuery(databaseId, { sql: capped, mode, timeoutMs, rowLimit });
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return {
    columns: data.columns ?? [],
    rows,
    rowCount: data.rowCount ?? rows.length,
    durationMs: data.durationMs ?? 0,
    commandType: (query.match(/^[A-Za-z]+/)?.[0] || "UNKNOWN").toUpperCase(),
    isDestructive: destructive.isDestructive,
    mode,
    truncated: Boolean(data.truncated),
    warning: data.truncated ? `Result truncated to ${rowLimit} rows` : undefined,
  };
}

export async function getSchemaViaRunner(databaseId: string): Promise<TableSchema[]> {
  const cols = await runnerQuery(databaseId, {
    mode: "read", timeoutMs: 10000, rowLimit: 1000,
    sql: `SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default
            FROM information_schema.columns c
            JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
           WHERE c.table_schema NOT IN ('pg_catalog','information_schema') AND c.table_schema NOT LIKE 'pg_toast%'
             AND t.table_type IN ('BASE TABLE','VIEW')
           ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
  });
  const pks = await runnerQuery(databaseId, {
    mode: "read", timeoutMs: 10000, rowLimit: 1000,
    sql: `SELECT kcu.table_schema, kcu.table_name, kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
           WHERE tc.constraint_type = 'PRIMARY KEY'`,
  });
  const counts = await runnerQuery(databaseId, {
    mode: "read", timeoutMs: 10000, rowLimit: 1000,
    sql: `SELECT n.nspname AS table_schema, c.relname AS table_name, GREATEST(c.reltuples,0)::bigint AS estimate
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema')`,
  });
  const pkSet = new Set((pks.rows ?? []).map((r: any) => `${r.table_schema}.${r.table_name}.${r.column_name}`));
  const countMap = new Map<string, number>((counts.rows ?? []).map((r: any) => [`${r.table_schema}.${r.table_name}`, Number(r.estimate) || 0] as [string, number]));
  const tables = new Map<string, TableSchema>();
  for (const r of cols.rows ?? []) {
    const key = `${r.table_schema}.${r.table_name}`;
    let table = tables.get(key);
    if (!table) {
      table = {
        tableName: r.table_schema === "public" ? r.table_name : key,
        schema: r.table_schema, name: r.table_name, columns: [],
        rowCountEstimate: countMap.get(key) ?? 0,
      };
      tables.set(key, table);
    }
    const current: TableSchema = table;
    current.columns.push({
      name: r.column_name, type: r.data_type,
      nullable: r.is_nullable === "YES",
      isPrimaryKey: pkSet.has(`${key}.${r.column_name}`),
      defaultValue: r.column_default || undefined,
    });
  }
  return Array.from(tables.values());
}

/** Seed fixtures/custom SQL via the runner (multi-statement, write mode). Caller enforces roles. */
export async function seedViaRunner(databaseId: string, sql: string): Promise<void> {
  await runnerQuery(databaseId, { sql, mode: "write", multiStatement: true, timeoutMs: 30000, rowLimit: 1 });
}
