import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { Client } from "pg";
import { maybeDecrypt } from "@/lib/crypto/env-encryption";
import { shouldUseRunnerQuery, seedViaRunner } from "@/lib/query-studio/runner";

export const dynamic = "force-dynamic";

const FIXTURES: Record<string, { label: string; sql: string; tables: string[]; rows: number }> = {
  ecommerce: {
    label: "E-commerce (users, products, orders)",
    tables: ["sb_users", "sb_products", "sb_orders"],
    rows: 160,
    sql: `
CREATE TABLE IF NOT EXISTS sb_users (id SERIAL PRIMARY KEY, email TEXT UNIQUE, name TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS sb_products (id SERIAL PRIMARY KEY, name TEXT, price_cents INT, stock INT, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS sb_orders (id SERIAL PRIMARY KEY, user_id INT REFERENCES sb_users(id), total_cents INT, status TEXT DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW());
INSERT INTO sb_users (email, name) SELECT 'user' || i || '@example.com', 'Test User ' || i FROM generate_series(1,10) i ON CONFLICT DO NOTHING;
INSERT INTO sb_products (name, price_cents, stock) SELECT 'Product ' || i, (random()*9900+100)::int, (random()*100)::int FROM generate_series(1,50) i;
INSERT INTO sb_orders (user_id, total_cents, status) SELECT (random()*9+1)::int, (random()*50000+1000)::int, (ARRAY['pending','paid','shipped','delivered'])[floor(random()*4+1)::int] FROM generate_series(1,100) i;
`,
  },
  blog: {
    label: "Blog (posts, comments)",
    tables: ["sb_posts", "sb_comments"],
    rows: 220,
    sql: `
CREATE TABLE IF NOT EXISTS sb_posts (id SERIAL PRIMARY KEY, title TEXT, body TEXT, published BOOLEAN DEFAULT true, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS sb_comments (id SERIAL PRIMARY KEY, post_id INT REFERENCES sb_posts(id), author TEXT, body TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
INSERT INTO sb_posts (title, body) SELECT 'Sample Post ' || i, 'This is the body of post number ' || i || '. Example content for testing.' FROM generate_series(1,20) i;
INSERT INTO sb_comments (post_id, author, body) SELECT (random()*19+1)::int, 'Commenter ' || i, 'This is comment ' || i FROM generate_series(1,200) i;
`,
  },
  saas: {
    label: "SaaS (workspaces, users, subscriptions)",
    tables: ["sb_ws", "sb_ws_users", "sb_subscriptions"],
    rows: 35,
    sql: `
CREATE TABLE IF NOT EXISTS sb_ws (id SERIAL PRIMARY KEY, name TEXT, slug TEXT UNIQUE, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS sb_ws_users (id SERIAL PRIMARY KEY, workspace_id INT REFERENCES sb_ws(id), email TEXT, role TEXT DEFAULT 'member', created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS sb_subscriptions (id SERIAL PRIMARY KEY, workspace_id INT REFERENCES sb_ws(id), plan TEXT, status TEXT DEFAULT 'active', started_at TIMESTAMPTZ DEFAULT NOW());
INSERT INTO sb_ws (name, slug) SELECT 'Workspace ' || i, 'ws-' || i FROM generate_series(1,5) i ON CONFLICT DO NOTHING;
INSERT INTO sb_ws_users (workspace_id, email, role) SELECT (random()*4+1)::int, 'member' || i || '@example.com', (ARRAY['owner','admin','member'])[floor(random()*3+1)::int] FROM generate_series(1,25) i;
INSERT INTO sb_subscriptions (workspace_id, plan, status) SELECT i, (ARRAY['free','pro','enterprise'])[floor(random()*3+1)::int], 'active' FROM generate_series(1,5) i;
`,
  },
};

export async function GET() {
  return NextResponse.json({
    fixtures: Object.entries(FIXTURES).map(([key, f]) => ({ key, label: f.label, tables: f.tables, rows: f.rows })),
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: databaseId } = await params;
  const body = await req.json().catch(() => ({}));
  const fixture = body.fixture as string | undefined;
  const customSql = body.customSql as string | undefined;

  if (!fixture && !customSql) {
    return NextResponse.json({ error: "Must provide fixture or customSql" }, { status: 400 });
  }

  // Find DB record and verify membership
  const dbRecord = await db.databaseInstance.findFirst({
    where: {
      id: databaseId,
      environment: {
        project: {
          deletedAt: null,
          workspace: { members: { some: { userId: session.user.id } } },
        },
      },
    },
    select: {
      id: true, connectionUrl: true, provider: true, status: true,
      environment: { select: { project: { select: { workspaceId: true } } } },
    },
  });

  if (!dbRecord) {
    return NextResponse.json({ error: "Database not found or access denied" }, { status: 404 });
  }

  // Seeding writes to the database: VIEWERs may not seed at all, and
  // arbitrary customSql is restricted to OWNER/ADMIN (F-04).
  const member = await db.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId: dbRecord.environment.project.workspaceId,
        userId: session.user.id,
      },
    },
    select: { role: true },
  });
  if (!member || member.role === "VIEWER") {
    return NextResponse.json({ error: "Viewers cannot seed databases" }, { status: 403 });
  }
  if (customSql && member.role !== "OWNER" && member.role !== "ADMIN") {
    return NextResponse.json({ error: "customSql seeding requires the OWNER or ADMIN role" }, { status: 403 });
  }
  if (dbRecord.provider !== "POSTGRES") {
    return NextResponse.json({ error: "Seed fixtures are only supported for PostgreSQL databases" }, { status: 400 });
  }
  if (dbRecord.status !== "ACTIVE") {
    return NextResponse.json({ error: "Database is not ACTIVE" }, { status: 400 });
  }

  let sql: string;
  let tables: string[];
  let expectedRows: number;

  if (fixture && FIXTURES[fixture]) {
    sql = FIXTURES[fixture].sql;
    tables = FIXTURES[fixture].tables;
    expectedRows = FIXTURES[fixture].rows;
  } else if (customSql) {
    sql = customSql;
    tables = [];
    expectedRows = 0;
  } else {
    return NextResponse.json({ error: "Unknown fixture key" }, { status: 400 });
  }

  const seedUrl = maybeDecrypt(dbRecord.connectionUrl);
  if (shouldUseRunnerQuery(dbRecord.provider, seedUrl)) {
    try {
      await seedViaRunner(dbRecord.id, sql);
      return NextResponse.json({ success: true, tablesCreated: tables, rowsInserted: expectedRows });
    } catch (err: any) {
      return NextResponse.json({ error: err.message || "Seed failed" }, { status: 500 });
    }
  }
  const client = new Client({ connectionString: seedUrl, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    // Execute each statement individually
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    let rowsInserted = 0;
    for (const stmt of statements) {
      const result = await client.query(stmt);
      if (result.rowCount && result.rowCount > 0 && stmt.toUpperCase().trimStart().startsWith("INSERT")) {
        rowsInserted += result.rowCount;
      }
    }

    return NextResponse.json({
      success: true,
      tablesCreated: tables,
      rowsInserted: rowsInserted || expectedRows,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Seed failed" }, { status: 500 });
  } finally {
    await client.end().catch(() => undefined);
  }
}
