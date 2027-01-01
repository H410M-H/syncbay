/**
 * Syncbay PaaS — Developer CLI Implementation (M6 Core)
 * Provides local & remote terminal interface for deployment automation, status monitoring, and manifest generation.
 */

import fs from "fs";
import crypto from "crypto";
import path from "path";
import { generateStarterManifest, generateGitHubWorkflow, parseManifest } from "../lib/manifest/parser";

export const CLI_BANNER = `
\x1b[38;5;51m  ____  \x1b[38;5;201m_   _ \x1b[38;5;45m_   _ \x1b[38;5;129m ____  \x1b[38;5;208m____     \x1b[38;5;49m_    \x1b[38;5;198m__   __\x1b[0m
\x1b[38;5;51m / ___| \x1b[38;5;201m| | | |\x1b[38;5;45m \ | |\x1b[38;5;129m/ ___| \x1b[38;5;208m| __ )   \x1b[38;5;49m/ \\   \x1b[38;5;198m\\ \\ / /\x1b[0m
\x1b[38;5;51m \\___ \\ \x1b[38;5;201m| |_| |\x1b[38;5;45m  \\| |\x1b[38;5;129m |     \x1b[38;5;208m|  _ \\  \x1b[38;5;49m/ _ \\   \x1b[38;5;198m\\ V / \x1b[0m
\x1b[38;5;51m  ___) |\x1b[38;5;201m  _  |\x1b[38;5;45m |\\  |\x1b[38;5;129m |___  \x1b[38;5;208m| |_) ) \x1b[38;5;49m/ ___ \\   \x1b[38;5;198m| |  \x1b[0m
\x1b[38;5;51m |____/ \x1b[38;5;201m|_| |_|\x1b[38;5;45m_| \\_|\x1b[38;5;129m\\____| \x1b[38;5;208m|____/ \x1b[38;5;49m/_/   \\_\\  \x1b[38;5;198m|_|  \x1b[0m
 \x1b[38;5;246m:: SYNCBAY EDGE HYPER-PLANE CLI v0.2.0 :: The Railway & Vercel Challenger\x1b[0m
`;

export const CLI_VERSION = "0.2.0";

export interface CliOptions {
  token?: string;
  apiUrl?: string;
  project?: string;
  service?: string;
  env?: string;
  githubActions?: boolean;
  json?: boolean;
  tarball?: string;
  commit?: string;
  instant?: boolean;
}

/** Authenticated JSON API call; throws with server error message. */
export async function api(options: CliOptions, method: string, path: string, body?: unknown): Promise<any> {
  if (!options.token) throw new Error("No API token provided. Pass --token or set SYNCBAY_API_TOKEN");
  const res = await fetch(`${options.apiUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${options.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${data.error || res.statusText} (HTTP ${res.status})`);
  return data;
}

export function print(options: CliOptions, data: unknown, human: () => void) {
  if (options.json) console.log(JSON.stringify(data, null, 2));
  else human();
}

export function parseCliArgs(args: string[]): { command: string; options: CliOptions; extraArgs: string[] } {
  let command = "help";
  const options: CliOptions = {
    token: process.env.SYNCBAY_API_TOKEN,
    apiUrl: process.env.SYNCBAY_API_URL || "https://www.syncbay.app",
    project: process.env.SYNCBAY_PROJECT,
    env: "production",
  };
  const extraArgs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      command = "help";
    } else if (arg.startsWith("--token=")) {
      options.token = arg.split("=")[1];
    } else if (arg === "--token" && i + 1 < args.length) {
      options.token = args[++i];
    } else if (arg.startsWith("--url=")) {
      options.apiUrl = arg.split("=")[1];
    } else if (arg === "--url" && i + 1 < args.length) {
      options.apiUrl = args[++i];
    } else if (arg.startsWith("--project=")) {
      options.project = arg.split("=")[1];
    } else if (arg === "--project" && i + 1 < args.length) {
      options.project = args[++i];
    } else if (arg.startsWith("--service=")) {
      options.service = arg.split("=")[1];
    } else if (arg === "--service" && i + 1 < args.length) {
      options.service = args[++i];
    } else if (arg.startsWith("--env=")) {
      options.env = arg.split("=")[1];
    } else if (arg === "--github-actions") {
      options.githubActions = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--instant") {
      options.instant = true;
    } else if (arg.startsWith("--tarball=")) {
      options.tarball = arg.split("=").slice(1).join("=");
    } else if (arg === "--tarball" && i + 1 < args.length) {
      options.tarball = args[++i];
    } else if (arg.startsWith("--commit=")) {
      options.commit = arg.split("=")[1];
    } else if (arg === "--commit" && i + 1 < args.length) {
      options.commit = args[++i];
    } else if (arg === "--version" || arg === "-v") {
      command = "version";
    } else if (!arg.startsWith("-") && command === "help") {
      command = arg;
    } else {
      extraArgs.push(arg);
    }
  }

  return { command, options, extraArgs };
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { command, options, extraArgs } = parseCliArgs(argv);

  switch (command) {
    case "help": {
      console.log(CLI_BANNER);
      console.log(`
\x1b[1mUSAGE:\x1b[0m
  $ syncbay <command> [flags]

\x1b[1mCOMMANDS:\x1b[0m
  \x1b[36minit\x1b[0m                Generate a starter syncbay.json manifest & GitHub CI workflow
  \x1b[36mdeploy / up\x1b[0m         Deploy project or service to the Syncbay edge platform
  \x1b[36mstatus\x1b[0m              Show workspace/project status from the API (requires token)
  \x1b[36mlogs <service>\x1b[0m      Stream live container build and runtime stdout/stderr logs
  \x1b[36mwhoami\x1b[0m              Verify API token authentication and workspace membership
  \x1b[36mdb list\x1b[0m             List managed PostgreSQL, Redis, and MySQL instances
  \x1b[36mmanifest validate\x1b[0m   Validate syntax and references of local syncbay.json
  \x1b[36mversion\x1b[0m             Print CLI version
  \x1b[36mprojects / services\x1b[0m List projects / services (--project <id>)
  \x1b[36mdeployments\x1b[0m         List deployments (--service <id>)
  \x1b[36menv list|set|unset\x1b[0m  Service env vars (names only on list)
  \x1b[36mdomains list|add|verify|remove\x1b[0m  Custom domains & aliases
  \x1b[36mrollback <id>\x1b[0m       Roll back (--instant for edge shift)
  \x1b[36mdeploy --tarball f\x1b[0m  Upload prebuilt .tar.gz and deploy it

\x1b[1mFLAGS:\x1b[0m
  --token <token>     Syncbay API token (or set SYNCBAY_API_TOKEN env var)
  --url <url>         Syncbay API base URL (default: https://www.syncbay.app)
  --project <id>      Project ID or name
  --service <name>    Target service name
  --env <name>        Environment target (default: production)
  --github-actions    Include .github/workflows/syncbay-deploy.yml during init
  --json              Machine-readable JSON output
  --tarball <file>    Prebuilt standalone .tar.gz to upload + deploy
  --commit <sha>      Commit SHA recorded for a tarball deploy
  --instant           Instant edge-shift rollback instead of redeploy
`);
      return 0;
    }

    case "init": {
      console.log(CLI_BANNER);
      const cwd = process.cwd();
      const manifestPath = path.join(cwd, "syncbay.json");
      const projectName = options.project || path.basename(cwd) || "my-syncbay-app";

      const manifest = generateStarterManifest(projectName);
      try {
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: "utf-8", flag: "wx" });
        console.log(`\x1b[32m✔ Created\x1b[0m syncbay.json configuration for project "${projectName}"`);
      } catch (err: any) {
        if (err?.code !== "EEXIST") throw err;
        console.log(`\x1b[33m[!] Warning:\x1b[0m syncbay.json already exists at ${manifestPath}`);
      }

      if (options.githubActions) {
        const workflowsDir = path.join(cwd, ".github", "workflows");
        fs.mkdirSync(workflowsDir, { recursive: true });
        const workflowFile = path.join(workflowsDir, "syncbay-deploy.yml");
        fs.writeFileSync(workflowFile, generateGitHubWorkflow(projectName), "utf-8");
        console.log(`\x1b[32m✔ Created\x1b[0m GitHub Actions workflow at .github/workflows/syncbay-deploy.yml`);
      }

      console.log(`\n\x1b[36mNext steps:\x1b[0m`);
      console.log(`  1. Set your SYNCBAY_API_TOKEN environment variable`);
      console.log(`  2. Run 'syncbay deploy' to trigger your first edge build`);
      return 0;
    }

    case "manifest": {
      const sub = extraArgs[0] || "validate";
      if (sub === "validate") {
        const manifestPath = path.join(process.cwd(), "syncbay.json");
        if (!fs.existsSync(manifestPath)) {
          console.error(`\x1b[31m[x] Error:\x1b[0m No syncbay.json found in current directory.`);
          return 1;
        }
        try {
          const content = fs.readFileSync(manifestPath, "utf-8");
          const parsed = parseManifest(content);
          console.log(`\x1b[32m✔ Manifest valid!\x1b[0m Project: ${parsed.project} | Services: ${parsed.services.length} | DBs: ${parsed.databases.length}`);
          return 0;
        } catch (err: any) {
          console.error(`\x1b[31m[x] Validation error:\x1b[0m ${err.message}`);
          return 1;
        }
      }
      return 0;
    }

    case "whoami": {
      console.log(CLI_BANNER);
      if (!options.token) {
        console.error(`\x1b[31m[x] Error:\x1b[0m No API token provided. Pass --token or set SYNCBAY_API_TOKEN`);
        return 1;
      }
      console.log(`Authenticating with Syncbay API at ${options.apiUrl}...`);
      try {
        const res = await fetch(`${options.apiUrl}/api/v1/projects`, {
          headers: { Authorization: `Bearer ${options.token}` },
        });
        const data = await res.json();
        if (!res.ok) {
          console.error(`\x1b[31m[x] Authentication failed:\x1b[0m ${data.error || res.statusText}`);
          return 1;
        }
        console.log(`\x1b[32m✔ Authenticated Successfully!\x1b[0m`);
        console.log(`  Workspace: \x1b[1m${data.workspace.name}\x1b[0m (${data.workspace.id})`);
        console.log(`  Active Projects: ${data.projects.length}`);
        return 0;
      } catch (err: any) {
        console.error(`\x1b[31m[x] Network error:\x1b[0m ${err.message}`);
        return 1;
      }
    }

    case "status": {
      console.log(CLI_BANNER);
      if (!options.token) {
        console.error(`\x1b[31m[x] Error:\x1b[0m No API token provided. Pass --token or set SYNCBAY_API_TOKEN. Status is read from the API; the CLI does not invent it offline.`);
        return 1;
      }
      let localProject = options.project;
      const manifestPath = path.join(process.cwd(), "syncbay.json");
      if (!localProject && fs.existsSync(manifestPath)) {
        try {
          localProject = parseManifest(fs.readFileSync(manifestPath, "utf-8")).project;
        } catch {}
      }
      try {
        const res = await fetch(`${options.apiUrl}/api/v1/projects`, {
          headers: { Authorization: `Bearer ${options.token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.error(`\x1b[31m[x] Status failed:\x1b[0m ${data.error || res.statusText} (HTTP ${res.status})`);
          return 1;
        }
        console.log(`\n\x1b[1mSyncbay Status (from API):\x1b[0m`);
        console.log(`  Workspace:  \x1b[36m${data.workspace.name}\x1b[0m (${data.workspace.id})`);
        const projects = localProject
          ? data.projects.filter((p: any) => p.name === localProject || p.id === localProject)
          : data.projects;
        if (localProject && projects.length === 0) {
          console.error(`\x1b[31m[x] Project not found:\x1b[0m '${localProject}' is not in this workspace.`);
          return 1;
        }
        if (projects.length === 0) console.log(`  No projects in this workspace yet.`);
        for (const p of projects) {
          console.log(`  Project:    \x1b[36m${p.name}\x1b[0m (${p.id}) — ${p.servicesCount} service(s)`);
        }
        console.log(`  Platform status: https://www.syncbay.app/status`);
        return 0;
      } catch (err: any) {
        console.error(`\x1b[31m[x] Status failed:\x1b[0m ${err.message}`);
        return 1;
      }
    }

    case "logs": {
      console.log(CLI_BANNER);
      const targetDeploymentId = extraArgs[0] || "latest";

      console.log(`\x1b[36m>> Streaming live logs for deployment:\x1b[0m \x1b[1m${targetDeploymentId}\x1b[0m\n`);
      
      if (!options.token) {
        console.error(`\x1b[31m[x] Error:\x1b[0m No API token provided. Pass --token or set SYNCBAY_API_TOKEN. Logs are streamed from the API; the CLI does not fabricate them offline.`);
        return 1;
      }

      try {
        const streamUrl = `${options.apiUrl}/api/deployments/${encodeURIComponent(targetDeploymentId)}/logs/stream`;
        const res = await fetch(streamUrl, {
          headers: { Authorization: `Bearer ${options.token}` },
        });

        if (!res.ok) {
          throw new Error(`Failed to stream logs: ${res.statusText}`);
        }

        const body = res.body as any;
        if (!body) {
           throw new Error("No response body");
        }

        const reader = body.getReader ? body.getReader() : null;
        if (!reader) {
          // Fallback for environments lacking ReadableStream getReader
          body.on('data', (chunk: Buffer) => {
             const lines = chunk.toString().split('\n');
             for (const line of lines) {
                if (line.startsWith('data: ')) {
                  const data = JSON.parse(line.slice(6));
                  const timestamp = new Date(data.timestamp || Date.now()).toISOString().slice(11, 19);
                  const source = data.stream || data.source || 'system';
                  const message = data.message || data.line || '';
                  console.log(`\x1b[90m${timestamp} [${source}]\x1b[0m ${message}`);
                }
             }
          });
          return new Promise(() => {}); // Wait indefinitely
        }

        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\n');
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6));
                const timestamp = new Date(data.timestamp || Date.now()).toISOString().slice(11, 19);
                const source = data.stream || data.source || 'system';
                const message = data.message || data.line || '';
                console.log(`\x1b[90m${timestamp} [${source}]\x1b[0m ${message}`);
              } catch {}
            }
          }
        }
        console.log(`\x1b[32m✔ Live streaming completed\x1b[0m`);
        return 0;
      } catch (err: any) {
        console.error(`\x1b[31m[x] Log streaming failed:\x1b[0m ${err.message}`);
        return 1;
      }
    }

    case "db": {
      console.log(CLI_BANNER);
      const sub = extraArgs[0] || "list";
      if (sub !== "list") {
        console.error(`Usage: syncbay db list`);
        return 1;
      }
      if (!options.token) {
        console.error(`\x1b[31m[x] Error:\x1b[0m No API token provided. Pass --token or set SYNCBAY_API_TOKEN. Databases are listed from the API; the CLI does not invent them offline.`);
        return 1;
      }
      try {
        const res = await fetch(`${options.apiUrl}/api/v1/databases`, {
          headers: { Authorization: `Bearer ${options.token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.error(`\x1b[31m[x] Database list failed:\x1b[0m ${data.error || res.statusText} (HTTP ${res.status})`);
          return 1;
        }
        console.log(`\x1b[1mManaged Database Instances:\x1b[0m\n`);
        if (!data.databases || data.databases.length === 0) {
          console.log(`  No databases found in this workspace.`);
        } else {
          for (const db of data.databases) {
            console.log(`  ${db.id}  ${db.name}  ${db.provider}  ${db.status}  (${db.project}/${db.environment})`);
          }
        }
        return 0;
      } catch (err: any) {
        console.error(`\x1b[31m[x] Database list failed:\x1b[0m ${err.message}`);
        return 1;
      }
    }

    case "deploy":
    case "up": {
      console.log(CLI_BANNER);
      if (!options.token) {
        console.error(`\x1b[31m[x] Error:\x1b[0m No API token provided. Pass --token or set SYNCBAY_API_TOKEN`);
        return 1;
      }
      if (!options.service) {
        console.error(`\x1b[31m[x] Error:\x1b[0m Target service ID missing. Pass --service <service_id>`);
        return 1;
      }

      if (options.tarball) {
        try {
          const buf = fs.readFileSync(options.tarball);
          const checksumSha256 = crypto.createHash("sha256").update(buf).digest("hex");
          const commitSha = (options.commit || "0000000").toLowerCase();
          const arch = process.arch === "arm64" ? "arm64" : "amd64";
          const nodeMajor = Number(process.versions.node.split(".")[0]);
          console.log(`>> Tarball ${options.tarball} ${(buf.length / 1048576).toFixed(1)} MiB sha256=${checksumSha256.slice(0, 12)}…`);
          const { upload } = await api(options, "POST", `/api/v1/services/${encodeURIComponent(options.service)}/tarball-upload`, {
            sizeBytes: buf.length, checksumSha256, commitSha, nodeMajor, arch,
          });
          const put = await fetch(upload.uploadUrl, { method: "PUT", headers: upload.requiredHeaders, body: buf as any });
          if (!put.ok) throw new Error(`Tarball upload failed: HTTP ${put.status}`);
          console.log(`✔ Uploaded artifact ${upload.artifactKey} (retained for rollback)`);
        } catch (err: any) {
          console.error(`[x] Tarball deploy failed: ${err.message}`);
          return 1;
        }
      }

      console.log(`\x1b[36m>> Preparing deployment to Syncbay Edge Cloud...\x1b[0m`);
      console.log(`   Target Service: ${options.service}`);
      console.log(`   Target Environment: ${options.env || 'production'}`);
      
      try {
         const res = await fetch(`${options.apiUrl}/api/v1/deployments`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${options.token}`
            },
            body: JSON.stringify({ serviceId: options.service })
         });
         
         const data = await res.json();
         if (!res.ok) {
           throw new Error(data.error || res.statusText);
         }
         
         console.log(`\x1b[32m✔ Deployment triggered!\x1b[0m Build pipeline initiated.`);
         console.log(`  Deployment ID: \x1b[1m${data.deploymentId}\x1b[0m`);
         console.log(`  Build ID:      ${data.buildId}`);
         console.log(`  Status:        \x1b[33m${data.status}\x1b[0m`);
         console.log(`\nTo view live logs, run:`);
         console.log(`  \x1b[36msyncbay logs ${data.deploymentId}\x1b[0m`);
         return 0;
      } catch (err: any) {
         console.error(`\x1b[31m[x] Deployment failed:\x1b[0m ${err.message}`);
         return 1;
      }
    }

    case "version": {
      console.log(options.json ? JSON.stringify({ version: CLI_VERSION }) : `syncbay ${CLI_VERSION}`);
      return 0;
    }

    case "projects": {
      try {
        const data = await api(options, "GET", "/api/v1/projects");
        print(options, data, () => {
          console.log(`Workspace: ${data.workspace.name} (${data.workspace.id})`);
          for (const p of data.projects) console.log(`  ${p.id}  ${p.name}  (${p.servicesCount} service(s))`);
        });
        return 0;
      } catch (err: any) { console.error(`[x] ${err.message}`); return 1; }
    }

    case "services": {
      if (!options.project) { console.error("[x] Pass --project <project_id>"); return 1; }
      try {
        const data = await api(options, "GET", `/api/v1/services?projectId=${encodeURIComponent(options.project)}`);
        print(options, data, () => {
          for (const sv of data.services) console.log(`  ${sv.id}  ${sv.name}  ${sv.sourceType}  ${sv.latestDeployment?.status || "-"}  ${sv.domains.join(", ")}`);
        });
        return 0;
      } catch (err: any) { console.error(`[x] ${err.message}`); return 1; }
    }

    case "deployments": {
      if (!options.service) { console.error("[x] Pass --service <service_id>"); return 1; }
      try {
        const data = await api(options, "GET", `/api/v1/deployments?serviceId=${encodeURIComponent(options.service)}`);
        print(options, data, () => {
          for (const d of data.deployments) console.log(`  ${d.id}  ${d.status}  ${(d.commitSha || "").slice(0, 7)}  ${d.createdAt}`);
        });
        return 0;
      } catch (err: any) { console.error(`[x] ${err.message}`); return 1; }
    }

    case "env": {
      const sub = extraArgs[0] || "list";
      if (!options.service) { console.error("[x] Pass --service <service_id>"); return 1; }
      const base = `/api/v1/services/${encodeURIComponent(options.service)}/env`;
      try {
        if (sub === "list") {
          const data = await api(options, "GET", base);
          print(options, data, () => { for (const v of data.variables) console.log(`  ${v.key}${v.isSecret ? " (secret)" : ""}`); });
        } else if (sub === "set") {
          const pair = extraArgs[1] || "";
          const eq = pair.indexOf("=");
          if (eq < 1) { console.error("Usage: syncbay env set KEY=value --service <id>  (value stays out of logs; prefer SYNCBAY_ENV_VALUE)"); return 1; }
          const key = pair.slice(0, eq);
          const value = process.env.SYNCBAY_ENV_VALUE ?? pair.slice(eq + 1);
          const data = await api(options, "POST", base, { key, value });
          print(options, data, () => console.log(`✔ Set ${key} (redeploy to apply)`));
        } else if (sub === "unset" || sub === "rm") {
          if (!extraArgs[1]) { console.error("Usage: syncbay env unset KEY --service <id>"); return 1; }
          const data = await api(options, "DELETE", `${base}?key=${encodeURIComponent(extraArgs[1])}`);
          print(options, data, () => console.log(`✔ Deleted ${extraArgs[1]}`));
        } else { console.error("Usage: syncbay env list|set|unset"); return 1; }
        return 0;
      } catch (err: any) { console.error(`[x] ${err.message}`); return 1; }
    }

    case "domains": {
      const sub = extraArgs[0] || "list";
      if (!options.service) { console.error("[x] Pass --service <service_id>"); return 1; }
      const base = `/api/v1/services/${encodeURIComponent(options.service)}/domains`;
      try {
        if (sub === "list") {
          const data = await api(options, "GET", base);
          print(options, data, () => { for (const d of data.domains) console.log(`  ${d.id}  ${d.hostname}  ${d.status}`); });
        } else if (sub === "add") {
          if (!extraArgs[1]) { console.error("Usage: syncbay domains add <hostname> --service <id>"); return 1; }
          const data = await api(options, "POST", base, { hostname: extraArgs[1] });
          print(options, data, () => {
            console.log(`✔ ${data.domain.hostname} ${data.domain.status} (${data.kind})`);
            const rec = data.domain.verificationRecords;
            if (rec) console.log(`  DNS: ${JSON.stringify(rec)}`);
          });
        } else if (sub === "verify") {
          if (!extraArgs[1]) { console.error("Usage: syncbay domains verify <domain_id> --service <id>"); return 1; }
          const data = await api(options, "POST", `${base}/${encodeURIComponent(extraArgs[1])}/verify`, {});
          print(options, data, () => console.log(`  ${data.domain.hostname} ${data.domain.status} ssl=${data.domain.sslStatus}`));
        } else if (sub === "remove" || sub === "rm") {
          if (!extraArgs[1]) { console.error("Usage: syncbay domains remove <domain_id> --service <id>"); return 1; }
          const data = await api(options, "DELETE", `${base}?domainId=${encodeURIComponent(extraArgs[1])}`);
          print(options, data, () => console.log(`✔ Deleted ${data.deleted}`));
        } else { console.error("Usage: syncbay domains list|add|verify|remove"); return 1; }
        return 0;
      } catch (err: any) { console.error(`[x] ${err.message}`); return 1; }
    }

    case "rollback": {
      const deploymentId = extraArgs[0];
      if (!deploymentId) { console.error("Usage: syncbay rollback <deployment_id> [--instant]"); return 1; }
      try {
        const data = options.instant
          ? await api(options, "POST", "/api/v1/deployments/rollback", { deploymentId, serviceId: options.service })
          : await api(options, "POST", "/api/v1/deployments", { deploymentId, redeploy: true });
        print(options, data, () => console.log(`✔ Rollback ${options.instant ? "(instant) " : ""}triggered: ${JSON.stringify(data.rollback ?? data)}`));
        return 0;
      } catch (err: any) { console.error(`[x] Rollback failed: ${err.message}`); return 1; }
    }


    default:
      console.error(`Unknown command: ${command}. Run 'syncbay help' for available commands.`);
      return 1;
  }
}

// Auto-run if executed directly as entrypoint
if (
  process.argv[1]?.endsWith("cli/index.ts") ||
  process.argv[1]?.endsWith("bin/syncbay.js") ||
  require.main === module
) {
  runCli().then((code) => {
    process.exit(code || 0);
  });
}

