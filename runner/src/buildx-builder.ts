/**
 * BuildKit builder selection.
 *
 * The default `docker` driver cannot export local cache
 * ("Cache export is not supported for the docker driver"), which broke every
 * build once local cache export was enabled by default. A `docker-container`
 * builder supports --cache-from/--cache-to type=local and, with --load,
 * loads the resulting image into the host Docker daemon for `docker run`.
 * If the container builder cannot be created/inspected (old Docker, no
 * socket permission, restricted host), builds fall back to the plain docker
 * driver without local cache export instead of failing.
 */
export interface BuilderExecutor {
  execute(command: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
}

export const DEFAULT_BUILDER_NAME = "syncbay-builder";

export function builderName(env: NodeJS.ProcessEnv = process.env): string {
  const name = (env.RUNNER_BUILDX_BUILDER || "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) ? name : DEFAULT_BUILDER_NAME;
}

/** True when `docker buildx inspect` output describes a docker-container builder. */
export function isContainerBuilder(inspectOutput: string): boolean {
  return /Driver:\s*docker-container\b/.test(inspectOutput);
}

/**
 * Ensure the named docker-container builder exists. Returns the builder name
 * on success, or null when the caller should fall back to the docker driver.
 */
export async function ensureContainerBuilder(
  executor: BuilderExecutor,
  log: (line: string) => void = () => {},
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  if (env.RUNNER_BUILDX_CONTAINER_BUILDER === "false") return null;
  const name = builderName(env);
  const inspect = await executor.execute(`docker buildx inspect ${name}`).catch(() => null);
  if (inspect?.exitCode === 0) {
    if (isContainerBuilder(`${inspect.stdout}\n${inspect.stderr}`)) return name;
    log(`[buildx] builder "${name}" is not docker-container; recreating it for local cache export`);
    await executor.execute(`docker buildx rm ${name}`).catch(() => null);
  }
  const created = await executor
    .execute(`docker buildx create --name ${name} --driver docker-container --driver-opt network=host`)
    .catch(() => null);
  if (created?.exitCode !== 0) {
    log(`[buildx] could not create docker-container builder "${name}"; falling back to docker driver without local cache export`);
    return null;
  }
  const verify = await executor.execute(`docker buildx inspect ${name}`).catch(() => null);
  if (verify?.exitCode !== 0 || !isContainerBuilder(`${verify.stdout}\n${verify.stderr}`)) {
    log(`[buildx] builder "${name}" did not verify as docker-container; falling back to docker driver`);
    return null;
  }
  log(`[buildx] using docker-container builder "${name}" (--load, local cache export/import)`);
  return name;
}

/** Build command prefix: container builder loads the image into Docker; fallback is plain docker build. */
export function dockerBuildPrefix(builder: string | null): string {
  return builder ? `docker buildx build --builder ${builder} --load` : "docker build";
}

/** Strip container-builder + local-cache flags for a one-shot docker-driver retry. */
export function fallbackBuildCommand(command: string, localCacheArgs: string): string {
  return command
    .replace(/^docker buildx build --builder \S+ --load/, "docker build")
    .replace(localCacheArgs, "");
}

export function isCacheExportUnsupported(output: string): boolean {
  return /Cache export is not supported for the docker driver/i.test(output);
}
