import type { HarnessId, LockedMcp, Lockfile, McpSpec, PinnedMcp } from "../types.js";

export type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface CompiledStdioLauncher {
  kind: "stdio";
  command: string;
  args: string[];
  env?: Record<string, string>;
  envVars?: string[];
}

export interface CompiledHttpLauncher {
  kind: "http";
  url: string;
  env?: Record<string, string>;
  envVars?: string[];
}

export type CompiledMcpLauncher = CompiledStdioLauncher | CompiledHttpLauncher;

const HARNESS_NATIVE_CAPABILITIES: Record<HarnessId, ReadonlySet<"web-fetch" | "web-search">> = {
  agy: new Set(["web-search"]),
  claude: new Set(["web-fetch", "web-search"]),
  codex: new Set(["web-search"])
};

export function shouldInstallMcpForHarness(mcp: Pick<McpSpec, "harnesses" | "skipIfNative" | "forceAll">, harness: HarnessId): boolean {
  if (mcp.harnesses && mcp.harnesses.length > 0 && !mcp.harnesses.includes(harness)) {
    return false;
  }
  if (!mcp.forceAll && mcp.skipIfNative && mcp.skipIfNative.length > 0) {
    const nativeCaps = HARNESS_NATIVE_CAPABILITIES[harness];
    if (mcp.skipIfNative.every((cap) => nativeCaps.has(cap))) {
      return false;
    }
  }
  return true;
}

export function isExactVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(version.trim());
}

export async function fetchLatestNpmVersion(pkg: string, fetcher: FetchLike = globalThis.fetch): Promise<string> {
  const encoded = pkg.startsWith("@") ? `@${encodeURIComponent(pkg.slice(1))}` : encodeURIComponent(pkg);
  const url = `https://registry.npmjs.org/${encoded}/latest`;
  const res = await fetcher(url);
  if (!res.ok) {
    throw new Error(`Failed to resolve npm package ${pkg} (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { version?: string };
  if (!data.version) {
    throw new Error(`npm registry returned no version for ${pkg}`);
  }
  return data.version;
}

export async function fetchLatestPypiVersion(pkg: string, fetcher: FetchLike = globalThis.fetch): Promise<string> {
  const url = `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;
  const res = await fetcher(url);
  if (!res.ok) {
    throw new Error(`Failed to resolve PyPI package ${pkg} (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { info?: { version?: string } };
  if (!data.info?.version) {
    throw new Error(`PyPI returned no version for ${pkg}`);
  }
  return data.info.version;
}

export interface McpResolutionResult {
  pinned: PinnedMcp[];
  updatedLocks: Record<string, LockedMcp>;
  changes: Array<{ name: string; packageName?: string; from?: string; to: string }>;
  warnings: string[];
}

export async function resolveMcps(
  specs: Array<McpSpec & { sourcePack?: string }>,
  existingLock: Lockfile,
  options?: { refresh?: boolean; offline?: boolean; fetcher?: FetchLike }
): Promise<McpResolutionResult> {
  const fetcher = options?.fetcher ?? globalThis.fetch;
  const refresh = options?.refresh ?? false;
  const offline = options?.offline ?? false;

  const pinned: PinnedMcp[] = [];
  const updatedLocks: Record<string, LockedMcp> = { ...existingLock.mcps };
  const changes: Array<{ name: string; packageName?: string; from?: string; to: string }> = [];
  const warnings: string[] = [];

  for (const spec of specs) {
    const sourcePack = spec.sourcePack ?? "user";
    if (spec.transport === "command" || spec.transport === "http") {
      pinned.push({ ...spec, sourcePack });
      continue;
    }

    const pkg = spec.package;
    if (!pkg) {
      throw new Error(`MCP "${spec.name}" with transport "${spec.transport}" must specify "package".`);
    }

    const locked = existingLock.mcps[spec.name];
    let resolvedVersion: string | undefined;

    if (spec.version && isExactVersion(spec.version)) {
      resolvedVersion = spec.version.trim();
    } else if (!refresh && locked && locked.package === pkg && locked.transport === spec.transport) {
      resolvedVersion = locked.version;
    } else if (!offline) {
      try {
        resolvedVersion =
          spec.transport === "npm"
            ? await fetchLatestNpmVersion(pkg, fetcher)
            : await fetchLatestPypiVersion(pkg, fetcher);
      } catch (err) {
        if (locked && locked.package === pkg) {
          resolvedVersion = locked.version;
          warnings.push(`Could not reach registry for MCP "${spec.name}" (${pkg}); keeping locked version ${locked.version}.`);
        } else {
          warnings.push(
            `Could not resolve version for MCP "${spec.name}" (${pkg}): ${(err as Error).message}. Using unpinned launcher.`
          );
        }
      }
    } else if (locked && locked.package === pkg) {
      resolvedVersion = locked.version;
    } else {
      warnings.push(`Offline mode and no lock entry for MCP "${spec.name}" (${pkg}); using unpinned launcher.`);
    }

    if (resolvedVersion) {
      const prevVersion = locked?.version;
      if (prevVersion !== resolvedVersion) {
        changes.push({ name: spec.name, packageName: pkg, from: prevVersion, to: resolvedVersion });
      }
      updatedLocks[spec.name] = {
        transport: spec.transport,
        package: pkg,
        version: resolvedVersion,
        resolvedAt: new Date().toISOString()
      };
    }

    pinned.push({
      ...spec,
      resolvedVersion,
      sourcePack
    });
  }

  return { pinned, updatedLocks, changes, warnings };
}

export function compileMcpLauncher(mcp: PinnedMcp): CompiledMcpLauncher {
  if (mcp.transport === "http") {
    if (!mcp.url) {
      throw new Error(`HTTP MCP "${mcp.name}" is missing "url".`);
    }
    return {
      kind: "http",
      url: mcp.url,
      env: mcp.env,
      envVars: mcp.envVars
    };
  }

  if (mcp.transport === "command") {
    if (!mcp.command) {
      throw new Error(`Command MCP "${mcp.name}" is missing "command".`);
    }
    return {
      kind: "stdio",
      command: mcp.command,
      args: mcp.args ?? [],
      env: mcp.env,
      envVars: mcp.envVars
    };
  }

  if (mcp.transport === "npm") {
    const pkgSpec = mcp.resolvedVersion ? `${mcp.package}@${mcp.resolvedVersion}` : mcp.package!;
    return {
      kind: "stdio",
      command: "npx",
      args: ["-y", pkgSpec, ...(mcp.args ?? [])],
      env: mcp.env,
      envVars: mcp.envVars
    };
  }

  // pypi -> uvx
  const pkgSpec = mcp.resolvedVersion ? `${mcp.package}==${mcp.resolvedVersion}` : mcp.package!;
  const args = mcp.command
    ? ["--from", pkgSpec, mcp.command, ...(mcp.args ?? [])]
    : [pkgSpec, ...(mcp.args ?? [])];
  return {
    kind: "stdio",
    command: "uvx",
    args,
    env: mcp.env,
    envVars: mcp.envVars
  };
}
