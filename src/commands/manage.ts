import type { VibepackPaths } from "../paths.js";
import type { McpSpec } from "../types.js";
import { createDefaultConfig, loadLockfile, loadUserConfig, saveUserConfig } from "../config.js";
import { listBuiltinPacks } from "../packs/builtins.js";
import { loadPack } from "../packs/loader.js";
import { composeVibe } from "../packs/composer.js";
import { detectHarnesses } from "../harnesses/detect.js";
import { shouldInstallMcpForHarness } from "../mcp/resolver.js";
import { formatSyncReport, runSync } from "./sync.js";

function normalizePackRef(ref: string): string {
  if (ref.startsWith("builtin:") || ref.startsWith("local:") || ref.startsWith("gh:")) {
    return ref;
  }
  const builtins = new Set(listBuiltinPacks().map((b) => b.name));
  if (builtins.has(ref)) return `builtin:${ref}`;
  if (ref.startsWith("/") || ref.startsWith("./") || ref.startsWith("../") || ref.startsWith("~")) {
    return `local:${ref}`;
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(@.+)?$/.test(ref)) {
    return `gh:${ref}`;
  }
  return ref;
}

export async function runAddPack(
  paths: VibepackPaths,
  rawRef: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean }
): Promise<string> {
  const ref = normalizePackRef(rawRef);
  const config = loadUserConfig(paths) ?? createDefaultConfig([]);
  const lock = loadLockfile(paths);

  // Validate pack loads cleanly before saving
  const loaded = loadPack(ref, {
    homeDir: paths.homeDir,
    packsCacheDir: paths.packsCacheDir,
    lockfile: lock
  });

  if (!config.packs.includes(loaded.id)) {
    config.packs.push(loaded.id);
    if (!options?.dryRun) {
      saveUserConfig(paths, config);
    }
  }

  const lines = [`Added pack: ${loaded.id} (${loaded.manifest.version})`];
  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}

export async function runRemovePack(
  paths: VibepackPaths,
  rawRef: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean }
): Promise<string> {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}.`);
  }

  const ref = normalizePackRef(rawRef);
  const before = config.packs.length;
  config.packs = config.packs.filter((p) => p !== ref && p !== rawRef);
  if (config.packs.length === before) {
    throw new Error(`Pack "${rawRef}" is not in your config.`);
  }

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [`Removed pack: ${ref}`];
  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}

export async function runAddMcp(
  paths: VibepackPaths,
  spec: McpSpec,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean }
): Promise<string> {
  const config = loadUserConfig(paths) ?? createDefaultConfig();
  const mcps = [...(config.mcps ?? [])].filter((m) => m.name !== spec.name);
  mcps.push(spec);
  config.mcps = mcps;

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [`Configured MCP "${spec.name}" (${spec.transport}${spec.package ? `: ${spec.package}` : ""})`];
  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}

export async function runRemoveMcp(
  paths: VibepackPaths,
  name: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean }
): Promise<string> {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}.`);
  }
  const existing = config.mcps ?? [];
  const next = existing.filter((m) => m.name !== name);
  if (next.length === existing.length) {
    throw new Error(`MCP "${name}" is not in your user config. (If provided by a pack, remove the pack or restrict its harnesses.)`);
  }
  config.mcps = next;
  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [`Removed MCP "${name}"`];
  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}

export function runList(paths: VibepackPaths): string {
  const config = loadUserConfig(paths);
  const lock = loadLockfile(paths);
  const detections = detectHarnesses(paths);

  const lines: string[] = [];
  lines.push("Detected harnesses:");
  for (const d of detections) {
    const status = d.installed ? "installed" : "not found";
    lines.push(`  - ${d.id}: ${status}${d.binaryPath ? ` (${d.binaryPath})` : ""}`);
  }

  if (!config) {
    lines.push("");
    lines.push(`No config yet at ${paths.configFile}. Run \`npx vibepack init\` to get started.`);
    lines.push("");
    lines.push("Built-in starter packs:");
    for (const b of listBuiltinPacks()) {
      lines.push(`  - builtin:${b.name}: ${b.description ?? ""}`);
    }
    return lines.join("\n");
  }

  const packs = config.packs.map((ref) =>
    loadPack(ref, { homeDir: paths.homeDir, packsCacheDir: paths.packsCacheDir, lockfile: lock })
  );
  const vibe = composeVibe(config, packs);

  lines.push("");
  lines.push(`Mode: ${vibe.mode}`);
  lines.push(`Active packs (${packs.length}):`);
  for (const p of packs) {
    const locked = lock.packs[p.id];
    const ver = locked?.commit ? locked.commit.slice(0, 7) : p.manifest.version;
    lines.push(`  - ${p.id} @ ${ver}${p.manifest.description ? ` — ${p.manifest.description}` : ""}`);
  }

  lines.push("");
  lines.push(`Managed MCP servers (${vibe.mcps.length}):`);
  if (vibe.mcps.length === 0) {
    lines.push("  (none)");
  } else {
    for (const m of vibe.mcps) {
      const locked = lock.mcps[m.name];
      const ver = locked?.version ?? m.version ?? "unpinned";
      const targets = (["agy", "claude", "codex"] as const).filter((h) => shouldInstallMcpForHarness(m, h));
      const detail = m.package ?? m.url ?? m.command ?? "";
      lines.push(`  - ${m.name} (${m.transport}: ${detail} @ ${ver}) -> [${targets.join(", ")}]`);
    }
  }

  if (config.remote?.repo) {
    lines.push("");
    lines.push(`Remote sync repo: ${config.remote.repo}`);
  }

  return lines.join("\n");
}
