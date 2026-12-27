/**
 * Migration importers (Phase A, A7a): turn an export from somewhere else into a
 * normalized {@link MigrationPlan} preview.
 *
 * Pure and dependency-free: no I/O, no logging, no provisioning. Supported inputs:
 *  - `.env` text (also Heroku-style config-var text),
 *  - a Docker Compose YAML subset (services, image/build, ports, environment in
 *    list or map form, depends_on, volumes, command) parsed by the small YAML
 *    subset parser below — anchors/aliases/merge keys are reported, not resolved,
 *  - Railway / Render / Heroku JSON exports, accepted defensively in the several
 *    shapes those platforms (and their CLIs/APIs) actually emit, plus a generic
 *    JSON fallback (flat env map, `{ key, value }` list, `{ services: [...] }`).
 *
 * Secret handling: env values are kept in the plan (a later, explicit apply step
 * needs them) but are never copied into warnings or error messages, and
 * {@link redactPlanForDisplay} returns a copy safe to render or log. Callers must
 * treat a raw plan as secret-bearing and must not log it.
 *
 * This module only produces a preview plan. It does not create services or
 * databases, copy data, or move traffic.
 */

export type MigrationSource = "env" | "docker-compose" | "railway" | "render" | "heroku" | "json";

export interface MigrationEnvVar {
  key: string;
  value: string;
}

export interface MigrationService {
  name: string;
  image?: string;
  /** Build context, with the Dockerfile noted when the source named one. */
  build?: string;
  command?: string;
  /** Container ports the service listens on (host-side mappings are dropped). */
  ports: number[];
  env: MigrationEnvVar[];
  dependsOn: string[];
  volumes: string[];
}

export interface MigrationDatabase {
  name: string;
  kind: "postgres" | "redis" | "valkey" | "mysql";
  image?: string;
  /** Compose/platform service this database was detected on, when applicable. */
  serviceName?: string;
}

export interface MigrationPlan {
  source: MigrationSource;
  name?: string;
  services: MigrationService[];
  databases: MigrationDatabase[];
  warnings: string[];
}

/** Largest import accepted (bytes). Real exports are far smaller. */
export const MIGRATION_MAX_BYTES = 256 * 1024;

export class MigrationImportError extends Error {}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SECRET_KEY = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API_?KEY|ACCESS_?KEY|CREDENTIAL|AUTH)/i;
const REDACTED = "[redacted]";

function assertSize(text: string): void {
  if (new TextEncoder().encode(text).length > MIGRATION_MAX_BYTES) {
    throw new MigrationImportError(`Import is larger than ${MIGRATION_MAX_BYTES / 1024} KiB`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** Unwraps arrays, `{ data: [...] }`, and GraphQL-ish `{ edges: [{ node }] }`. */
function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    if (Array.isArray(value.edges)) {
      return value.edges.map((e) => (isRecord(e) && "node" in e ? e.node : e));
    }
    if (Array.isArray(value.data)) return value.data;
    if (Array.isArray(value.nodes)) return value.nodes;
  }
  return [];
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function dedupePorts(ports: number[]): number[] {
  return [...new Set(ports.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535))];
}

function databaseKindFromImage(image: string): MigrationDatabase["kind"] | undefined {
  const base = image.split("@")[0].split("/").pop()?.split(":")[0].toLowerCase() ?? "";
  if (base === "postgres" || base === "postgresql" || base === "pgvector" || base.startsWith("postgres-")) return "postgres";
  if (base === "redis" || base.startsWith("redis-")) return "redis";
  if (base === "valkey" || base.startsWith("valkey-")) return "valkey";
  if (base === "mysql" || base === "mariadb" || base.startsWith("mysql-") || base.startsWith("mariadb-")) return "mysql";
  return undefined;
}

function databaseKindFromUrl(value: string): MigrationDatabase["kind"] | undefined {
  const scheme = value.split("://")[0]?.toLowerCase();
  if (scheme === "postgres" || scheme === "postgresql") return "postgres";
  if (scheme === "redis" || scheme === "rediss") return "redis";
  if (scheme === "valkey") return "valkey";
  if (scheme === "mysql" || scheme === "mariadb") return "mysql";
  return undefined;
}

function databaseKindFromText(text: string): MigrationDatabase["kind"] | undefined {
  const t = text.toLowerCase();
  if (t.includes("postgres")) return "postgres";
  if (t.includes("valkey")) return "valkey";
  if (t.includes("redis")) return "redis";
  if (t.includes("mysql") || t.includes("mariadb") || t.includes("jawsdb") || t.includes("cleardb")) return "mysql";
  return undefined;
}

/** Adds databases implied by connection-string env values; never copies the value. */
function detectDatabasesFromEnv(service: MigrationService, databases: MigrationDatabase[]): void {
  for (const { value } of service.env) {
    const kind = databaseKindFromUrl(value);
    if (!kind) continue;
    if (databases.some((d) => d.kind === kind && d.serviceName === service.name)) continue;
    // A URL pointing at an already-detected database service (e.g.
    // redis://cache:6379 in Compose) is that database, not a second one.
    const host = value.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/@:]+)/i)?.[1];
    if (host && databases.some((d) => d.serviceName === host || d.name === host)) continue;
    databases.push({ name: `${service.name}-${kind}`, kind, serviceName: service.name });
  }
}

function secretWarning(services: MigrationService[], warnings: string[]): void {
  const count = services.reduce(
    (n, s) => n + s.env.filter((e) => e.value !== "" && SECRET_KEY.test(e.key)).length,
    0
  );
  if (count > 0) {
    warnings.push(
      `${count} variable${count === 1 ? "" : "s"} look${count === 1 ? "s" : ""} like a secret; values are kept in the plan only and redacted for display. Rotate anything that was shared in plain text.`
    );
  }
}

function finishPlan(plan: MigrationPlan): MigrationPlan {
  for (const service of plan.services) {
    service.ports = dedupePorts(service.ports);
    service.dependsOn = dedupe(service.dependsOn);
    service.volumes = dedupe(service.volumes);
    detectDatabasesFromEnv(service, plan.databases);
  }
  secretWarning(plan.services, plan.warnings);
  plan.warnings = dedupe(plan.warnings);
  return plan;
}

/**
 * Returns a copy of the plan with every non-empty env value replaced, safe to
 * render in a preview UI or write to a log. The original plan is not mutated.
 */
export function redactPlanForDisplay(plan: MigrationPlan): MigrationPlan {
  return {
    ...plan,
    services: plan.services.map((s) => ({
      ...s,
      ports: [...s.ports],
      dependsOn: [...s.dependsOn],
      volumes: [...s.volumes],
      env: s.env.map((e) => ({ key: e.key, value: e.value === "" ? "" : REDACTED })),
    })),
    databases: plan.databases.map((d) => ({ ...d })),
    warnings: [...plan.warnings],
  };
}

// ─── .env text ────────────────────────────────────────────────────────────────

function unquoteEnvValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  // Unquoted: an inline comment starts at whitespace + '#'.
  const comment = value.search(/\s#/);
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}

/**
 * Parses `.env` text into a one-service plan. Comments, `export ` prefixes,
 * single/double quotes and multi-line double-quoted values are supported.
 * Invalid lines are reported by line number only — never by content.
 */
export function parseEnvText(text: string, options: { serviceName?: string; source?: MigrationSource } = {}): MigrationPlan {
  assertSize(text);
  const warnings: string[] = [];
  const env: MigrationEnvVar[] = [];
  const seen = new Map<string, number>();

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trim();
    const eq = line.indexOf("=");
    const key = eq >= 0 ? line.slice(0, eq).trim() : line;
    if (eq < 0 || !ENV_KEY.test(key)) {
      warnings.push(`Line ${i + 1} is not a KEY=value assignment and was skipped.`);
      continue;
    }
    let rawValue = line.slice(eq + 1).trim();
    // Multi-line double-quoted value: keep consuming until the closing quote.
    if (rawValue.startsWith('"') && !(rawValue.length >= 2 && rawValue.endsWith('"'))) {
      const startLine = i + 1;
      while (i + 1 < lines.length && !lines[i + 1].includes('"')) {
        i++;
        rawValue += `\n${lines[i]}`;
      }
      if (i + 1 < lines.length) {
        i++;
        rawValue += `\n${lines[i].slice(0, lines[i].indexOf('"') + 1)}`;
      } else {
        warnings.push(`Line ${startLine} opens a quoted value that never closes; it was taken as-is.`);
      }
    }
    const value = unquoteEnvValue(rawValue);
    if (seen.has(key)) warnings.push(`${key} is set more than once; the last value wins.`);
    seen.set(key, env.length);
    const existing = env.find((e) => e.key === key);
    if (existing) existing.value = value;
    else env.push({ key, value });
  }

  if (env.length === 0) throw new MigrationImportError("No KEY=value assignments were found in the env text.");

  const portVar = env.find((e) => e.key === "PORT");
  const port = portVar ? Number(portVar.value) : NaN;
  const service: MigrationService = {
    name: options.serviceName?.trim() || "app",
    ports: Number.isInteger(port) ? [port] : [],
    env,
    dependsOn: [],
    volumes: [],
  };
  return finishPlan({ source: options.source ?? "env", services: [service], databases: [], warnings });
}

// ─── YAML subset (for Docker Compose) ─────────────────────────────────────────

interface YamlLine {
  indent: number;
  content: string;
  num: number;
}

function stripYamlComment(content: string): string {
  let quote: string | null = null;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(content[i - 1]))) {
      return content.slice(0, i).trimEnd();
    }
  }
  return content;
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/** Splits `key: rest` where the colon is followed by a space or end-of-line. */
function splitYamlKey(content: string): { key: string; rest: string } | null {
  if (content.startsWith('"') || content.startsWith("'")) {
    const quote = content[0];
    const end = content.indexOf(quote, 1);
    if (end > 0 && content[end + 1] === ":") {
      return { key: content.slice(1, end), rest: content.slice(end + 2).trim() };
    }
    return null;
  }
  for (let i = 0; i < content.length; i++) {
    if (content[i] === ":" && (i === content.length - 1 || content[i + 1] === " ")) {
      const key = content.slice(0, i).trim();
      if (key === "" || key.includes("[") || key.includes("{")) return null;
      return { key, rest: content.slice(i + 1).trim() };
    }
  }
  return null;
}

class YamlSubsetParser {
  private lines: YamlLine[] = [];
  private pos = 0;
  readonly warnings: string[] = [];

  parse(text: string): unknown {
    const raw = text.replace(/\r\n?/g, "\n").split("\n");
    let documents = 0;
    raw.forEach((line, index) => {
      if (line.includes("\t")) {
        this.warnings.push(`Line ${index + 1} contains a tab; it was treated as spaces.`);
        line = line.replace(/\t/g, "  ");
      }
      const content = stripYamlComment(line.trim());
      if (content === "") return;
      if (content === "---") {
        documents++;
        return;
      }
      if (content === "...") return;
      const indent = line.length - line.trimStart().length;
      this.lines.push({ indent, content, num: index + 1 });
    });
    if (documents > 1) this.warnings.push("Multiple YAML documents found; only the first was read.");
    if (this.lines.length === 0) throw new MigrationImportError("The Compose file is empty.");
    const value = this.parseNode(this.lines[0].indent);
    if (this.pos < this.lines.length) {
      this.warnings.push(
        `Line ${this.lines[this.pos].num} could not be placed in the document structure and the rest was ignored.`
      );
    }
    return value;
  }

  private peek(): YamlLine | undefined {
    return this.lines[this.pos];
  }

  private parseNode(indent: number): unknown {
    const line = this.peek();
    if (!line || line.indent < indent) return null;
    if (line.content === "-" || line.content.startsWith("- ")) return this.parseList(line.indent);
    if (splitYamlKey(line.content)) return this.parseMap(line.indent);
    this.pos++;
    return this.parseInline(line.content, line.num);
  }

  private parseMap(indent: number): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    for (;;) {
      const line = this.peek();
      if (!line || line.indent !== indent) break;
      const split = splitYamlKey(line.content);
      if (!split) break;
      this.pos++;
      if (split.key === "<<") {
        this.warnings.push(`Line ${line.num}: YAML merge keys (<<) are not resolved by the importer; merged values were skipped.`);
        this.skipNested(indent);
        continue;
      }
      map[split.key] = this.parseValue(split.rest, indent, line.num);
    }
    return map;
  }

  private parseList(indent: number): unknown[] {
    const list: unknown[] = [];
    for (;;) {
      const line = this.peek();
      if (!line || line.indent !== indent || !(line.content === "-" || line.content.startsWith("- "))) break;
      const afterDash = line.content.slice(1);
      const item = afterDash.trim();
      const itemColumn = indent + 1 + (afterDash.length - afterDash.trimStart().length);
      if (item === "") {
        this.pos++;
        const next = this.peek();
        list.push(next && next.indent > indent ? this.parseNode(next.indent) : null);
      } else if (splitYamlKey(item)) {
        // Rewrite as a virtual map line at the item's column; following lines
        // of the same item are indented to that column in real Compose files.
        this.lines[this.pos] = { indent: itemColumn, content: item, num: line.num };
        list.push(this.parseMap(itemColumn));
      } else {
        this.pos++;
        list.push(this.parseInline(item, line.num));
      }
    }
    return list;
  }

  private skipNested(indent: number): void {
    const next = this.peek();
    if (next && next.indent > indent) this.parseNode(next.indent);
  }

  private parseValue(rest: string, indent: number, num: number): unknown {
    if (rest === "|" || rest === ">" || rest.startsWith("|-") || rest.startsWith(">-") || rest.startsWith("|+") || rest.startsWith(">+")) {
      const folded = rest.startsWith(">");
      const parts: string[] = [];
      for (;;) {
        const next = this.peek();
        if (!next || next.indent <= indent) break;
        parts.push(next.content);
        this.pos++;
      }
      return parts.join(folded ? " " : "\n");
    }
    if (/^&[^\s]+$/.test(rest) || /^!\S+$/.test(rest)) {
      // Bare anchor/tag: the real value is the nested block below.
      this.warnings.push(`Line ${num}: YAML anchors are not resolved by the importer; the anchored value was read as-is.`);
      rest = "";
    }
    if (rest !== "") return this.parseInline(rest, num);
    const next = this.peek();
    if (!next) return null;
    if (next.indent > indent) return this.parseNode(next.indent);
    // YAML allows a sequence at the same indent as its parent key.
    if (next.indent === indent && (next.content === "-" || next.content.startsWith("- "))) {
      return this.parseList(indent);
    }
    return null;
  }

  private parseInline(text: string, num: number): unknown {
    let value = text.trim();
    // Anchors and tags are noted, not resolved.
    const anchor = value.match(/^&[^\s]+\s+/);
    if (anchor) {
      this.warnings.push(`Line ${num}: YAML anchors are not resolved by the importer; the anchored value was read as-is.`);
      value = value.slice(anchor[0].length).trim();
    }
    if (/^\*[^\s]+$/.test(value)) {
      this.warnings.push(`Line ${num}: YAML alias ${value} cannot be resolved by the importer and was skipped.`);
      return null;
    }
    if (value.startsWith("!")) value = value.replace(/^!\S+\s+/, "");
    if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      return inner === "" ? [] : splitTopLevel(inner).map((p) => this.parseInline(p, num));
    }
    if (value.startsWith("{") && value.endsWith("}")) {
      const inner = value.slice(1, -1).trim();
      const map: Record<string, unknown> = {};
      if (inner !== "") {
        for (const part of splitTopLevel(inner)) {
          const split = splitYamlKey(part) ?? (() => {
            const i = part.indexOf(":");
            return i > 0 ? { key: part.slice(0, i).trim(), rest: part.slice(i + 1).trim() } : null;
          })();
          if (split) map[split.key] = this.parseInline(split.rest, num);
        }
      }
      return map;
    }
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      try {
        return JSON.parse(value) as string;
      } catch {
        return value.slice(1, -1);
      }
    }
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      return value.slice(1, -1).replace(/''/g, "'");
    }
    if (value === "null" || value === "~" || value === "Null" || value === "NULL") return null;
    if (value === "true" || value === "True") return true;
    if (value === "false" || value === "False") return false;
    if (/^-?\d+$/.test(value)) return Number(value);
    if (/^-?\d+\.\d+$/.test(value)) return Number(value);
    return value;
  }
}

// ─── Docker Compose ───────────────────────────────────────────────────────────

function parseComposePort(value: unknown, warnings: string[], serviceName: string): number | undefined {
  if (typeof value === "number") return value;
  if (isRecord(value)) {
    const target = Number(value.target);
    if (Number.isInteger(target)) return target;
    warnings.push(`Service ${serviceName}: a port mapping without a target port was skipped.`);
    return undefined;
  }
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim().replace(/\/(tcp|udp|sctp)$/i, "");
  if (cleaned.includes("-") && /\d+-\d+/.test(cleaned)) {
    warnings.push(`Service ${serviceName}: port ranges are not imported; list each port explicitly.`);
    return undefined;
  }
  const parts = cleaned.split(":");
  const container = Number(parts[parts.length - 1]);
  if (!Number.isInteger(container)) {
    warnings.push(`Service ${serviceName}: a port entry could not be read and was skipped.`);
    return undefined;
  }
  return container;
}

function envFromUnknown(value: unknown, warnings: string[], context: string): MigrationEnvVar[] {
  const env: MigrationEnvVar[] = [];
  const push = (key: string, raw: unknown) => {
    if (!ENV_KEY.test(key)) {
      warnings.push(`${context}: an environment entry with an invalid name was skipped.`);
      return;
    }
    if (raw === null || raw === undefined) {
      warnings.push(`${context}: ${key} has no value in the export; it will need to be set on Syncbay.`);
      env.push({ key, value: "" });
      return;
    }
    if (isRecord(raw)) {
      // Heroku app.json shape: { value, required, description }.
      const inner = asString(raw.value);
      if (inner !== undefined) env.push({ key, value: inner });
      else {
        if (raw.required === true) warnings.push(`${context}: ${key} is required and has no default in the export.`);
        env.push({ key, value: "" });
      }
      return;
    }
    env.push({ key, value: String(raw) });
  };

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") {
        const eq = entry.indexOf("=");
        if (eq >= 0) push(entry.slice(0, eq).trim(), entry.slice(eq + 1));
        else push(entry.trim(), null);
      } else if (isRecord(entry)) {
        const key = asString(entry.key) ?? asString(entry.name);
        if (!key) continue;
        if ("value" in entry) push(key, entry.value);
        else if (entry.fromDatabase || entry.fromService || entry.generateValue) {
          warnings.push(`${context}: ${key} is wired to another service/database or generated on the source platform; reconnect it after import.`);
          env.push({ key, value: "" });
        } else push(key, null);
      }
    }
  } else if (isRecord(value)) {
    for (const [key, raw] of Object.entries(value)) push(key, raw);
  }
  // Last value wins on duplicates, preserving first-seen order.
  const byKey = new Map<string, MigrationEnvVar>();
  for (const entry of env) byKey.set(entry.key, entry);
  return [...byKey.values()];
}

const COMPOSE_KNOWN_KEYS = new Set([
  "image", "build", "ports", "expose", "environment", "env_file", "depends_on",
  "volumes", "command", "entrypoint", "container_name", "restart", "networks",
  "healthcheck", "labels", "profiles", "deploy", "logging", "extra_hosts",
  "working_dir", "user", "tty", "stdin_open", "stop_grace_period",
]);
const COMPOSE_UNSUPPORTED_KEYS = new Set([
  "privileged", "network_mode", "cap_add", "cap_drop", "devices", "device_cgroup_rules",
  "security_opt", "sysctls", "ulimits", "tmpfs", "secrets", "configs", "links",
  "external_links", "dns", "hostname", "mac_address", "runtime", "cgroup_parent",
]);

/**
 * Parses a Docker Compose file (the subset documented at the top of this file)
 * into a plan. Database images (postgres/redis/valkey/mysql/mariadb) are also
 * reported in `databases`; the service itself stays in `services` so nothing
 * is silently dropped.
 */
export function parseDockerCompose(text: string): MigrationPlan {
  assertSize(text);
  const parser = new YamlSubsetParser();
  const doc = parser.parse(text);
  const warnings = [...parser.warnings];
  if (!isRecord(doc) || !isRecord(doc.services) || Object.keys(doc.services).length === 0) {
    throw new MigrationImportError("No services were found. Expected a Compose file with a top-level services map.");
  }
  if (isRecord(doc.networks) && Object.keys(doc.networks).length > 0) {
    warnings.push("Custom Compose networks are not imported; services reach each other by name on Syncbay.");
  }

  const services: MigrationService[] = [];
  const databases: MigrationDatabase[] = [];

  for (const [name, rawService] of Object.entries(doc.services)) {
    if (!isRecord(rawService)) {
      warnings.push(`Service ${name} has no readable definition and was skipped.`);
      continue;
    }
    const svc = rawService;
    for (const key of Object.keys(svc)) {
      if (COMPOSE_UNSUPPORTED_KEYS.has(key)) {
        warnings.push(`Service ${name}: "${key}" is not supported on Syncbay and was dropped from the plan.`);
      } else if (!COMPOSE_KNOWN_KEYS.has(key)) {
        warnings.push(`Service ${name}: unrecognized Compose key "${key}" was ignored.`);
      }
    }

    const image = asString(svc.image);
    let build: string | undefined;
    if (typeof svc.build === "string") build = svc.build;
    else if (isRecord(svc.build)) {
      const context = asString(svc.build.context) ?? ".";
      const dockerfile = asString(svc.build.dockerfile);
      build = dockerfile ? `${context} (dockerfile: ${dockerfile})` : context;
      if (svc.build.args !== undefined) {
        warnings.push(`Service ${name}: build args are not copied into the plan; re-enter any the build needs.`);
      }
      if (svc.build.secrets !== undefined) {
        warnings.push(`Service ${name}: build secrets are not imported.`);
      }
    }
    if (!image && !build) {
      warnings.push(`Service ${name} has neither image nor build; the plan cannot say how it would run.`);
    }

    const ports: number[] = [];
    for (const entry of asArray(svc.ports)) {
      const port = parseComposePort(entry, warnings, name);
      if (port !== undefined) ports.push(port);
    }
    for (const entry of asArray(svc.expose)) {
      const port = parseComposePort(entry, warnings, name);
      if (port !== undefined) ports.push(port);
    }

    const env = envFromUnknown(svc.environment, warnings, `Service ${name}`);
    if (svc.env_file !== undefined) {
      warnings.push(`Service ${name}: env_file is not read by the importer; paste its variables or import the .env file separately.`);
    }

    let dependsOn: string[] = [];
    if (Array.isArray(svc.depends_on)) dependsOn = svc.depends_on.map((d) => String(d));
    else if (isRecord(svc.depends_on)) dependsOn = Object.keys(svc.depends_on);

    const volumes: string[] = [];
    for (const entry of asArray(svc.volumes)) {
      if (typeof entry === "string") {
        volumes.push(entry);
        const source = entry.split(":")[0];
        if (source.startsWith(".") || source.startsWith("/") || source.startsWith("~")) {
          warnings.push(`Service ${name}: bind mount "${source}" points at a host path and will not migrate; its data must be copied separately.`);
        }
      } else if (isRecord(entry)) {
        const source = asString(entry.source);
        const target = asString(entry.target);
        if (target) volumes.push(source ? `${source}:${target}` : target);
        if (entry.type === "bind") {
          warnings.push(`Service ${name}: a bind mount will not migrate; its data must be copied separately.`);
        }
      }
    }
    if (volumes.length > 0) {
      warnings.push(`Service ${name}: volume contents are not copied by an import; plan a data migration for persistent data.`);
    }

    let command: string | undefined;
    if (typeof svc.command === "string") command = svc.command;
    else if (Array.isArray(svc.command)) command = svc.command.map((c) => String(c)).join(" ");
    if (svc.entrypoint !== undefined) {
      warnings.push(`Service ${name}: a custom entrypoint was noted but is not part of the plan; check the image still starts correctly.`);
    }
    if (isRecord(svc.deploy) && svc.deploy.replicas !== undefined) {
      warnings.push(`Service ${name}: deploy.replicas is not imported; set the instance count after import.`);
    }
    if (svc.profiles !== undefined) {
      warnings.push(`Service ${name}: Compose profiles are not imported; the service is included in the plan.`);
    }

    const service: MigrationService = { name, image, build, command, ports, env, dependsOn, volumes };
    services.push(service);

    if (image) {
      const kind = databaseKindFromImage(image);
      if (kind) databases.push({ name, kind, image, serviceName: name });
    }
    const interpolated = [image, build, ...env.map((e) => e.value)].some(
      (v) => typeof v === "string" && /\$\{?[A-Za-z_]/.test(v)
    );
    if (interpolated) {
      warnings.push(`Service ${name}: variable interpolation (\${...}) is left as-is; the importer does not resolve it against your shell or .env file.`);
    }
  }

  if (services.length === 0) throw new MigrationImportError("No readable services were found in the Compose file.");
  const known = new Set(services.map((s) => s.name));
  for (const service of services) {
    for (const dep of service.dependsOn) {
      if (!known.has(dep)) warnings.push(`Service ${service.name} depends on "${dep}", which is not defined in the file.`);
    }
  }

  return finishPlan({
    source: "docker-compose",
    name: asString(doc.name),
    services,
    databases,
    warnings,
  });
}

// ─── Railway / Render / Heroku / generic JSON ─────────────────────────────────

function portsFromEnv(env: MigrationEnvVar[]): number[] {
  const portVar = env.find((e) => e.key === "PORT");
  const port = portVar ? Number(portVar.value) : NaN;
  return Number.isInteger(port) ? [port] : [];
}

function portsFromUnknown(value: unknown): number[] {
  const ports: number[] = [];
  for (const entry of asArray(value)) {
    const n = typeof entry === "number" ? entry : isRecord(entry) ? Number(entry.port ?? entry.target) : Number(entry);
    if (Number.isInteger(n)) ports.push(n);
  }
  if (typeof value === "number") ports.push(value);
  return ports;
}

function serviceFromPlatformRecord(
  raw: Record<string, unknown>,
  fallbackName: string,
  warnings: string[]
): MigrationService {
  // Render API wraps the service; Railway GraphQL nodes nest source/variables.
  const svc = isRecord(raw.service) ? { ...raw, ...raw.service } : raw;
  const details = isRecord(svc.serviceDetails) ? svc.serviceDetails : {};
  const source = isRecord(svc.source) ? svc.source : {};
  const name = asString(svc.name) ?? fallbackName;

  const image = asString(svc.image) ?? asString(source.image) ?? asString(details.image);
  const repo = asString(source.repo) ?? asString(svc.repo) ?? asString(svc.repository);
  let build: string | undefined;
  const dockerfile =
    asString(svc.dockerfilePath) ?? asString(details.dockerfilePath) ??
    (isRecord(svc.build) ? asString(svc.build.dockerfilePath) : undefined);
  if (repo) build = dockerfile ? `${repo} (dockerfile: ${dockerfile})` : repo;
  else if (dockerfile) build = `. (dockerfile: ${dockerfile})`;
  else if (typeof svc.build === "string") build = svc.build;

  const command =
    asString(svc.startCommand) ?? asString(svc.command) ??
    (isRecord(svc.deploy) ? asString(svc.deploy.startCommand) : undefined) ??
    (typeof svc.run === "string" ? svc.run : undefined);

  const envRaw = svc.envVars ?? svc.variables ?? svc.env ?? svc.configVars ?? svc.config_vars;
  const env = envFromUnknown(envRaw, warnings, `Service ${name}`);

  const ports = [
    ...portsFromUnknown(svc.ports),
    ...portsFromUnknown(svc.port),
    ...portsFromUnknown(details.port),
  ];
  const portVar = env.find((e) => e.key === "PORT");
  if (portVar && Number.isInteger(Number(portVar.value))) ports.push(Number(portVar.value));

  const dependsOn = asArray(svc.dependsOn ?? svc.depends_on).map((d) =>
    isRecord(d) ? asString(d.name) ?? "" : String(d)
  ).filter((d) => d !== "");

  const volumes: string[] = [];
  const disk = isRecord(svc.disk) ? svc.disk : undefined;
  if (disk) {
    const mount = asString(disk.mountPath);
    if (mount) volumes.push(mount);
    warnings.push(`Service ${name}: a persistent disk is attached on the source platform; its contents are not copied by an import.`);
  }
  for (const v of asArray(svc.volumes)) {
    if (typeof v === "string") volumes.push(v);
    else if (isRecord(v) && asString(v.mountPath)) volumes.push(asString(v.mountPath) as string);
  }

  const replicas =
    svc.numInstances ?? svc.replicas ??
(isRecord(svc.deploy) ? svc.deploy.numReplicas : undefined);
  if (typeof replicas === "number" && replicas > 1) {
    warnings.push(`Service ${name} runs ${replicas} instances on the source platform; set the instance count after import.`);
  }
  const type = asString(svc.type);
  if (type && !["web", "worker", "pserv", "cron", "service"].includes(type)) {
    warnings.push(`Service ${name} has source type "${type}"; check how it should run on Syncbay.`);
  }
  if (type === "cron" || svc.schedule !== undefined) {
    warnings.push(`Service ${name} looks like a scheduled/cron job; recreate the schedule after import.`);
  }

  return { name, image, build, command, ports, env, dependsOn, volumes };
}

function detectPlatformSource(doc: Record<string, unknown>): MigrationSource {
  if (doc.addons !== undefined || doc.formation !== undefined || doc.buildpacks !== undefined || doc.stack !== undefined) {
    return "heroku";
  }
  const container = isRecord(doc.project) ? doc.project : doc;
  const services = asArray(container.services);
  const first = services.find(isRecord);
  if (first && (first.envVars !== undefined || first.serviceDetails !== undefined || doc.databases !== undefined)) {
    return "render";
  }
  if (
    doc.variables !== undefined ||
    container.variables !== undefined ||
    (first && (first.variables !== undefined || isRecord(first.source))) ||
    (isRecord(doc.build) && doc.build.builder !== undefined)
  ) {
    return "railway";
  }
  if (isRecord(doc.env) && Object.values(doc.env).some((v) => isRecord(v) && ("required" in v || "generator" in v))) {
    return "heroku";
  }
  return "json";
}

/**
 * Parses a Railway, Render, or Heroku JSON export (or a generic JSON shape)
 * into a plan. Shapes are read defensively: unknown keys are ignored and
 * anything unrecognized produces a warning rather than a guess. Pass `source`
 * when the caller already knows which platform the export came from.
 */
export function parsePlatformExport(
  input: string | unknown,
  source?: Exclude<MigrationSource, "env" | "docker-compose">
): MigrationPlan {
  let doc: unknown = input;
  if (typeof input === "string") {
    assertSize(input);
    try {
      doc = JSON.parse(input);
    } catch {
      throw new MigrationImportError("The export is not valid JSON.");
    }
  }

  const warnings: string[] = [];
  const databases: MigrationDatabase[] = [];
  let services: MigrationService[] = [];
  let name: string | undefined;
  let resolvedSource: MigrationSource = source ?? "json";

  // Flat env list: [{ key, value }, ...]
  if (Array.isArray(doc) && doc.length > 0 && doc.every((e) => isRecord(e) && (e.key !== undefined || e.name !== undefined))) {
    const env = envFromUnknown(doc, warnings, "Import");
    services = [{ name: "app", ports: portsFromEnv(env), env, dependsOn: [], volumes: [] }];
    return finishPlan({ source: resolvedSource, services, databases, warnings });
  }
  // Bare service list: [{ name, ... }, ...]
  if (Array.isArray(doc) && doc.length > 0 && doc.every(isRecord)) {
    services = doc.map((s, i) => serviceFromPlatformRecord(s, `service-${i + 1}`, warnings));
    return finishPlan({ source: resolvedSource, services, databases, warnings });
  }
  if (!isRecord(doc)) {
    throw new MigrationImportError("The export must be a JSON object or list; nothing recognizable was found.");
  }

  if (!source) resolvedSource = detectPlatformSource(doc);
  name = asString(doc.name) ?? (isRecord(doc.project) ? asString(doc.project.name) : undefined);

  // Project-wrapped shapes (Railway GraphQL-ish): { project: { services: ... } }
  const container: Record<string, unknown> =
    isRecord(doc.project) && (doc.project.services !== undefined || doc.project.variables !== undefined)
      ? doc.project
      : doc;

  const rawServices = asArray(container.services);
  if (rawServices.length > 0) {
    services = rawServices
      .filter(isRecord)
      .map((s, i) => serviceFromPlatformRecord(s, `service-${i + 1}`, warnings));
  }

  // Heroku app.json formation: { web: { quantity }, worker: { quantity } }
  if (services.length === 0 && isRecord(doc.formation)) {
    services = Object.entries(doc.formation).map(([proc, spec]) => {
      const quantity = isRecord(spec) ? spec.quantity : undefined;
      if (typeof quantity === "number" && quantity > 1) {
        warnings.push(`Process ${proc} runs ${quantity} dynos on Heroku; set the instance count after import.`);
      }
      return { name: proc, ports: [], env: [], dependsOn: [], volumes: [] };
    });
  }

  // Single-service exports (railway.json, one Render service, app.json env).
  if (services.length === 0) {
    const single = serviceFromPlatformRecord(container, name ?? "app", warnings);
    if (single.env.length > 0 || single.image || single.build || single.command) {
      services = [single];
    }
  }

  // Flat config-vars map: { KEY: "value", ... } (Heroku config export).
  if (services.length === 0) {
    const entries = Object.entries(doc).filter(([k, v]) => ENV_KEY.test(k) && (typeof v === "string" || typeof v === "number"));
    if (entries.length > 0 && entries.length === Object.keys(doc).length) {
      const env = envFromUnknown(doc, warnings, "Import");
      services = [{ name: "app", ports: portsFromEnv(env), env, dependsOn: [], volumes: [] }];
      if (!source) resolvedSource = "json";
    }
  }

  // Attach env declared at the top level (app.json env, project variables).
  const topEnvRaw = container === doc ? undefined : container.variables;
  const declaredEnv = envFromUnknown(doc.env ?? topEnvRaw, warnings, "Import");
  if (declaredEnv.length > 0 && services.length > 0) {
    const target = services[0];
    const have = new Set(target.env.map((e) => e.key));
    target.env = [...target.env, ...declaredEnv.filter((e) => !have.has(e.key))];
  }

  // Databases: Render databases list, Heroku addons, image/name detection.
  for (const entry of asArray(doc.databases)) {
    if (isRecord(entry)) {
      const dbName = asString(entry.name) ?? asString(entry.databaseName) ?? "database";
      const kind = databaseKindFromText(`${dbName} ${asString(entry.type) ?? ""} ${asString(entry.engine) ?? ""}`) ?? "postgres";
      databases.push({ name: dbName, kind });
    } else if (typeof entry === "string") {
      const kind = databaseKindFromText(entry);
      if (kind) databases.push({ name: entry, kind });
    }
  }
  for (const entry of asArray(doc.addons)) {
    const plan = isRecord(entry) ? asString(entry.plan) ?? asString(entry.addon_service) ?? "" : String(entry);
    const kind = databaseKindFromText(plan);
    if (kind) databases.push({ name: plan.split(":")[0] || kind, kind });
    else if (plan) warnings.push(`Addon "${plan.split(":")[0]}" has no Syncbay equivalent in the plan; replace it manually.`);
  }
  for (const service of services) {
    const kind =
      (service.image ? databaseKindFromImage(service.image) : undefined) ??
      (/^(postgres|redis|valkey|mysql|mariadb)(-|_|$)/i.test(service.name)
        ? databaseKindFromText(service.name)
        : undefined);
    if (kind && !databases.some((d) => d.serviceName === service.name)) {
      databases.push({ name: service.name, kind, image: service.image, serviceName: service.name });
    }
  }
  if (databases.length > 0) {
    warnings.push("Detected databases are listed in the plan only; no data is copied by an import. Plan a dump/restore or replication cutover separately.");
  }

  if (services.length === 0) {
    throw new MigrationImportError(
      "Nothing recognizable was found in the export. Expected services, formation, env/config vars, or a flat KEY=value map."
    );
  }
  return finishPlan({ source: resolvedSource, name, services, databases, warnings });
}

/**
 * Auto-detecting entry point: JSON goes to the platform importer, text with a
 * top-level `services:` map goes to the Compose importer, anything else is
 * treated as `.env` text. A `hint` overrides detection; a platform hint with
 * env text parses the text and labels the plan with that platform.
 */
export function parseMigrationInput(input: string, hint?: MigrationSource): MigrationPlan {
  assertSize(input);
  const trimmed = input.trim();
  if (trimmed === "") throw new MigrationImportError("The import is empty.");
  const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (hint === "docker-compose") return parseDockerCompose(input);
  if (hint === "env") return parseEnvText(input);
  if (hint) {
    return looksJson ? parsePlatformExport(input, hint) : parseEnvText(input, { source: hint });
  }
  if (looksJson) return parsePlatformExport(input);
  if (/^services\s*:/m.test(input)) return parseDockerCompose(input);
  return parseEnvText(input);
}
