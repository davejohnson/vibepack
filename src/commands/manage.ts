import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import type { McpSpec, ProfileOverride, UserConfig } from "../types.js";
import {
  createDefaultConfig,
  loadLockfile,
  loadState,
  loadUserConfig,
  saveLockfile,
  saveState,
  saveUserConfig
} from "../config.js";
import { listBuiltinPacks } from "../packs/builtins.js";
import { loadPack, loadPacks } from "../packs/loader.js";
import { composeVibe } from "../packs/composer.js";
import {
  assertValidProfileName,
  listProfileNames,
  resolveActiveProfile,
  resolveEffectiveConfig
} from "../profiles.js";
import { detectHarnesses } from "../harnesses/detect.js";
import { resolveMcps, shouldInstallMcpForHarness, type FetchLike } from "../mcp/resolver.js";
import { formatSyncReport, runSync } from "./sync.js";

/**
 * A local pack is stored in config and read again by later commands run from
 * any folder, so a path relative to the current folder is made absolute here.
 * Paths starting with ~ are kept as written so they stay portable across machines.
 */
function absoluteLocalRef(rawPath: string): string {
  if (rawPath === "~" || rawPath.startsWith("~/")) return `local:${rawPath}`;
  return `local:${path.resolve(rawPath)}`;
}

export function normalizePackRef(ref: string): string {
  if (ref.startsWith("local:")) return absoluteLocalRef(ref.slice("local:".length));
  if (ref.startsWith("builtin:") || ref.startsWith("gh:")) {
    return ref;
  }
  const builtins = new Set(listBuiltinPacks().map((b) => b.name));
  if (builtins.has(ref)) return `builtin:${ref}`;
  if (
    ref === "." ||
    ref === ".." ||
    ref.startsWith("/") ||
    ref.startsWith("./") ||
    ref.startsWith("../") ||
    ref.startsWith("~")
  ) {
    return absoluteLocalRef(ref);
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(@.+)?$/.test(ref)) {
    return `gh:${ref}`;
  }
  return ref;
}

function ensureProfileEntry(config: UserConfig, profileName: string): ProfileOverride {
  config.profiles ??= {};
  config.profiles[profileName] ??= {};
  return config.profiles[profileName];
}

export async function runAddPack(
  paths: VibepackPaths,
  rawRef: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean; profile?: string }
): Promise<string> {
  const ref = normalizePackRef(rawRef);
  const config = loadUserConfig(paths) ?? createDefaultConfig([]);
  const lock = loadLockfile(paths);
  const state = loadState(paths);
  const targetProfile = options?.profile ? assertValidProfileName(options.profile) : undefined;

  // Validate pack loads cleanly before saving
  // Check it alongside what is already followed, the way sync will load it: a pack
  // followed directly takes the place of the copy a bundle would bring.
  // Without --profile the pack joins the shared list, and this machine will load it under its active profile.
  const checkedProfile = targetProfile ?? state.activeProfile;
  const targetEntry = checkedProfile ? config.profiles?.[checkedProfile] : undefined;
  const excluded = new Set(targetEntry?.excludePacks ?? []);
  excluded.delete(ref);
  const alreadyFollowed = [...config.packs.filter((p) => !excluded.has(p)), ...(targetEntry?.packs ?? [])];
  const loadOptions = { homeDir: paths.homeDir, packsCacheDir: paths.packsCacheDir, lockfile: lock };
  const loaded = loadPack(ref, loadOptions);
  loadPacks([...alreadyFollowed.filter((p) => p !== loaded.id), loaded.id], { ...loadOptions, exclude: excluded });

  if (targetProfile) {
    const profile = ensureProfileEntry(config, targetProfile);
    if (profile.excludePacks?.includes(loaded.id)) {
      profile.excludePacks = profile.excludePacks.filter((p) => p !== loaded.id);
      if (profile.excludePacks.length === 0) delete profile.excludePacks;
    }
    const existing = profile.packs ?? [];
    if (!existing.includes(loaded.id)) {
      profile.packs = [...existing, loaded.id];
    }
    if (!options?.dryRun) {
      saveUserConfig(paths, config);
    }
  } else if (!config.packs.includes(loaded.id)) {
    config.packs.push(loaded.id);
    if (!options?.dryRun) {
      saveUserConfig(paths, config);
    }
  }

  const scopeLabel = targetProfile ? ` to profile "${targetProfile}"` : "";
  const lines = [`Added pack: ${loaded.id} (${loaded.manifest.version})${scopeLabel}`];
  const affectsLocalHarnesses = !targetProfile || targetProfile === state.activeProfile;
  if (!options?.noSync) {
    if (affectsLocalHarnesses) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        configOverride: options?.dryRun ? config : undefined
      });
      lines.push(formatSyncReport(report));
    } else {
      lines.push(
        `Active profile is "${state.activeProfile ?? "default"}" — local harnesses were not modified. Run \`npx vibepack push\` to sync profile "${targetProfile}".`
      );
    }
  }
  return lines.join("\n");
}

export async function runRemovePack(
  paths: VibepackPaths,
  rawRef: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean; profile?: string }
): Promise<string> {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}.`);
  }

  const state = loadState(paths);
  const ref = normalizePackRef(rawRef);
  const targetProfile = options?.profile ? assertValidProfileName(options.profile) : undefined;
  let actionLabel = `Removed pack: ${ref}`;

  if (targetProfile) {
    const profile = config.profiles?.[targetProfile];
    if (!profile) {
      throw new Error(`Profile "${targetProfile}" is not defined in config.json.`);
    }
    const profilePacks = profile.packs ?? [];
    const filtered = profilePacks.filter((p) => p !== ref && p !== rawRef);
    if (filtered.length !== profilePacks.length) {
      profile.packs = filtered.length > 0 ? filtered : undefined;
      if (!profile.packs) delete profile.packs;
      actionLabel = `Removed pack ${ref} from profile "${targetProfile}"`;
    } else if (config.packs.includes(ref) || config.packs.includes(rawRef)) {
      const targetRef = config.packs.includes(ref) ? ref : rawRef;
      const excluded = new Set(profile.excludePacks ?? []);
      excluded.add(targetRef);
      profile.excludePacks = Array.from(excluded);
      actionLabel = `Excluded shared pack ${targetRef} in profile "${targetProfile}"`;
    } else {
      throw new Error(`Pack "${rawRef}" is not active in profile "${targetProfile}".`);
    }
  } else {
    const before = config.packs.length;
    config.packs = config.packs.filter((p) => p !== ref && p !== rawRef);
    if (config.packs.length === before) {
      throw new Error(`Pack "${rawRef}" is not in your config.`);
    }
  }

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [actionLabel];
  const affectsLocalHarnesses = !targetProfile || targetProfile === state.activeProfile;
  if (!options?.noSync) {
    if (affectsLocalHarnesses) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        configOverride: options?.dryRun ? config : undefined
      });
      lines.push(formatSyncReport(report));
    } else {
      lines.push(
        `Active profile is "${state.activeProfile ?? "default"}" — local harnesses were not modified. Run \`npx vibepack push\` to sync profile "${targetProfile}".`
      );
    }
  }
  return lines.join("\n");
}

export async function runAddMcp(
  paths: VibepackPaths,
  spec: McpSpec,
  options?: {
    dryRun?: boolean;
    noSync?: boolean;
    offline?: boolean;
    profile?: string;
    fetcher?: FetchLike;
    which?: (cmd: string) => string | null;
  }
): Promise<string> {
  const config = loadUserConfig(paths) ?? createDefaultConfig();
  const state = loadState(paths);
  const targetProfile = options?.profile ? assertValidProfileName(options.profile) : undefined;

  if (targetProfile) {
    const profile = ensureProfileEntry(config, targetProfile);
    if (profile.excludeMcps?.includes(spec.name)) {
      profile.excludeMcps = profile.excludeMcps.filter((m) => m !== spec.name);
      if (profile.excludeMcps.length === 0) delete profile.excludeMcps;
    }
    const mcps = [...(profile.mcps ?? [])].filter((m) => m.name !== spec.name);
    mcps.push(spec);
    profile.mcps = mcps;
  } else {
    const mcps = [...(config.mcps ?? [])].filter((m) => m.name !== spec.name);
    mcps.push(spec);
    config.mcps = mcps;
  }

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const scopeLabel = targetProfile ? ` in profile "${targetProfile}"` : "";
  const lines = [
    `Configured MCP "${spec.name}" (${spec.transport}${spec.package ? `: ${spec.package}` : ""})${scopeLabel}`
  ];

  const affectsLocalHarnesses = !targetProfile || targetProfile === state.activeProfile;
  if (!options?.noSync) {
    if (affectsLocalHarnesses) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        configOverride: options?.dryRun ? config : undefined,
        fetcher: options?.fetcher,
        which: options?.which
      });
      lines.push(formatSyncReport(report));
    } else {
      // Pin npm/pypi MCP in vibepack.lock.json so pushing immediately carries an exact pin for the target profile
      if (spec.transport === "npm" || spec.transport === "pypi") {
        const prevLock = loadLockfile(paths);
        const res = await resolveMcps([spec], prevLock, {
          offline: options?.offline,
          fetcher: options?.fetcher
        });
        const pinned = res.pinned[0];
        if (!options?.dryRun) {
          saveLockfile(paths, { ...prevLock, mcps: res.updatedLocks });
        }
        if (pinned?.resolvedVersion) {
          lines.push(
            `${options?.dryRun ? "[dry-run] Would pin" : "Pinned"} ${spec.package} @ ${pinned.resolvedVersion} in vibepack.lock.json.`
          );
        }
        for (const w of res.warnings) {
          lines.push(`! ${w}`);
        }
      }
      lines.push(
        `Active profile is "${state.activeProfile ?? "default"}" — local harnesses were not modified. Run \`npx vibepack push\` to sync profile "${targetProfile}".`
      );
    }
  }
  return lines.join("\n");
}

export async function runRemoveMcp(
  paths: VibepackPaths,
  name: string,
  options?: { dryRun?: boolean; noSync?: boolean; offline?: boolean; profile?: string }
): Promise<string> {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}.`);
  }
  const state = loadState(paths);
  const targetProfile = options?.profile ? assertValidProfileName(options.profile) : undefined;
  let actionLabel = `Removed MCP "${name}"`;

  if (targetProfile) {
    const profile = config.profiles?.[targetProfile];
    if (!profile) {
      throw new Error(`Profile "${targetProfile}" is not defined in config.json.`);
    }
    const existing = profile.mcps ?? [];
    const next = existing.filter((m) => m.name !== name);
    if (next.length !== existing.length) {
      profile.mcps = next.length > 0 ? next : undefined;
      if (!profile.mcps) delete profile.mcps;
      actionLabel = `Removed MCP "${name}" from profile "${targetProfile}"`;
    } else {
      const excluded = new Set(profile.excludeMcps ?? []);
      excluded.add(name);
      profile.excludeMcps = Array.from(excluded);
      actionLabel = `Excluded MCP "${name}" in profile "${targetProfile}"`;
    }
  } else {
    const existing = config.mcps ?? [];
    const next = existing.filter((m) => m.name !== name);
    if (next.length === existing.length) {
      throw new Error(
        `MCP "${name}" is not in your user config. (If provided by a pack, remove the pack or exclude it in a profile.)`
      );
    }
    config.mcps = next;
  }

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [actionLabel];
  const affectsLocalHarnesses = !targetProfile || targetProfile === state.activeProfile;
  if (!options?.noSync) {
    if (affectsLocalHarnesses) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        configOverride: options?.dryRun ? config : undefined
      });
      lines.push(formatSyncReport(report));
    } else {
      lines.push(
        `Active profile is "${state.activeProfile ?? "default"}" — local harnesses were not modified. Run \`npx vibepack push\` to sync profile "${targetProfile}".`
      );
    }
  }
  return lines.join("\n");
}

export function runProfileList(paths: VibepackPaths): string {
  const config = loadUserConfig(paths);
  if (!config) {
    return `No config yet at ${paths.configFile}. Run \`npx vibepack init\` to get started.`;
  }
  const state = loadState(paths);
  const names = listProfileNames(config);

  const lines: string[] = [];
  lines.push(`Active profile on this machine: ${state.activeProfile ?? "default (shared base)"}`);
  lines.push("");
  if (names.length === 0) {
    lines.push("Configured profiles: (none)");
    lines.push("Create one with `npx vibepack profile create <name>`.");
    return lines.join("\n");
  }

  lines.push(`Configured profiles (${names.length}):`);
  for (const name of names) {
    const p = config.profiles![name];
    const marker = state.activeProfile === name ? "*" : " ";
    const activeTag = state.activeProfile === name ? " (active)" : "";
    const parts: string[] = [];
    if (p.packs?.length) parts.push(`+${p.packs.length} pack(s)`);
    if (p.excludePacks?.length) parts.push(`-${p.excludePacks.length} pack(s)`);
    if (p.mcps?.length) parts.push(`${p.mcps.length} MCP(s)`);
    if (p.excludeMcps?.length) parts.push(`-${p.excludeMcps.length} MCP(s)`);
    if (p.personalRules) parts.push(p.replacePersonalRules ? "replaces personalRules" : "+personalRules");
    if (p.mode) parts.push(`mode=${p.mode}`);
    const summary = parts.length > 0 ? ` [${parts.join(", ")}]` : "";
    const desc = p.description ? ` — ${p.description}` : "";
    lines.push(`  ${marker} ${name}${activeTag}${summary}${desc}`);
  }
  return lines.join("\n");
}

export async function runProfileCreate(
  paths: VibepackPaths,
  rawName: string,
  options?: {
    description?: string;
    use?: boolean;
    dryRun?: boolean;
    noSync?: boolean;
    offline?: boolean;
    fetcher?: FetchLike;
    which?: (cmd: string) => string | null;
  }
): Promise<string> {
  const name = assertValidProfileName(rawName);
  const config = loadUserConfig(paths) ?? createDefaultConfig();
  if (config.profiles?.[name]) {
    throw new Error(`Profile "${name}" already exists in config.json.`);
  }

  config.profiles ??= {};
  config.profiles[name] = options?.description ? { description: options.description } : {};

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [
    options?.dryRun ? `[dry-run] Would create profile "${name}"` : `Created profile "${name}"`
  ];

  if (options?.use) {
    if (!options?.dryRun) {
      const state = loadState(paths);
      state.activeProfile = name;
      saveState(paths, state);
    }
    lines.push(`Active profile set to "${name}"`);
    if (!options?.noSync) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        profile: name,
        configOverride: options?.dryRun ? config : undefined,
        fetcher: options?.fetcher,
        which: options?.which
      });
      lines.push(formatSyncReport(report));
    }
  }
  return lines.join("\n");
}

export async function runProfileUse(
  paths: VibepackPaths,
  rawName: string | null,
  options?: {
    dryRun?: boolean;
    noSync?: boolean;
    offline?: boolean;
    fetcher?: FetchLike;
    which?: (cmd: string) => string | null;
  }
): Promise<string> {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}. Run \`npx vibepack init\` first.`);
  }

  const targetProfile = resolveActiveProfile(rawName, undefined);
  // Validate target profile exists before modifying state
  resolveEffectiveConfig(config, targetProfile);

  if (!options?.dryRun) {
    const state = loadState(paths);
    if (targetProfile) {
      state.activeProfile = targetProfile;
    } else {
      delete state.activeProfile;
    }
    saveState(paths, state);
  }

  const label = targetProfile ? `"${targetProfile}"` : "default (shared base)";
  const lines = [
    options?.dryRun
      ? `[dry-run] Would switch active profile to ${label}`
      : `Active profile set to ${label}`
  ];

  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline,
      profile: targetProfile ?? null,
      fetcher: options?.fetcher,
      which: options?.which
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}

export async function runProfileRemove(
  paths: VibepackPaths,
  rawName: string,
  options?: {
    dryRun?: boolean;
    noSync?: boolean;
    offline?: boolean;
    fetcher?: FetchLike;
    which?: (cmd: string) => string | null;
  }
): Promise<string> {
  const name = assertValidProfileName(rawName);
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}.`);
  }
  if (!config.profiles?.[name]) {
    throw new Error(`Profile "${name}" is not defined in config.json.`);
  }

  delete config.profiles[name];
  if (Object.keys(config.profiles).length === 0) {
    delete config.profiles;
  }

  const state = loadState(paths);
  const wasActive = state.activeProfile === name;

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
    if (wasActive) {
      delete state.activeProfile;
      saveState(paths, state);
    }
  }

  const lines = [`Removed profile "${name}"`];
  if (wasActive) {
    lines.push("Active profile cleared (reverted to default shared base).");
    if (!options?.noSync) {
      lines.push("");
      const report = await runSync(paths, {
        dryRun: options?.dryRun,
        offline: options?.offline,
        profile: null,
        configOverride: options?.dryRun ? config : undefined,
        fetcher: options?.fetcher,
        which: options?.which
      });
      lines.push(formatSyncReport(report));
    }
  }
  return lines.join("\n");
}

export function runList(paths: VibepackPaths, options?: { profile?: string | null }): string {
  const rawConfig = loadUserConfig(paths);
  const lock = loadLockfile(paths);
  const state = loadState(paths);
  const detections = detectHarnesses(paths);

  const lines: string[] = [];
  lines.push("Detected harnesses:");
  for (const d of detections) {
    const status = d.installed ? "installed" : "not found";
    lines.push(`  - ${d.id}: ${status}${d.binaryPath ? ` (${d.binaryPath})` : ""}`);
  }

  if (!rawConfig) {
    lines.push("");
    lines.push(`No config yet at ${paths.configFile}. Run \`npx vibepack init\` to get started.`);
    lines.push("");
    lines.push("Built-in starter packs:");
    for (const b of listBuiltinPacks()) {
      lines.push(`  - builtin:${b.name}: ${b.description ?? ""}`);
    }
    return lines.join("\n");
  }

  const activeProfile = resolveActiveProfile(options?.profile, state.activeProfile);
  const { config, excludeMcps, excludePacks } = resolveEffectiveConfig(rawConfig, activeProfile);

  const packs = loadPacks(config.packs, {
    homeDir: paths.homeDir,
    packsCacheDir: paths.packsCacheDir,
    lockfile: lock,
    exclude: excludePacks
  });
  const vibe = composeVibe(config, packs, { excludeMcps });

  lines.push("");
  const profileNames = listProfileNames(rawConfig);
  if (activeProfile || profileNames.length > 0) {
    lines.push(`Profile: ${activeProfile ?? "default (shared base)"}`);
    if (profileNames.length > 0) {
      lines.push(`Available profiles: ${profileNames.join(", ")}`);
    }
  }
  lines.push(`Mode: ${vibe.mode}`);
  lines.push(`Active packs (${packs.length}):`);
  for (const p of packs) {
    const locked = lock.packs[p.id];
    // An included pack comes with the pack that includes it, not from its own pin.
    const commit = p.includedBy ? p.commit : locked?.commit;
    const ver = commit ? commit.slice(0, 7) : p.manifest.version;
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

  if (rawConfig.remote?.repo) {
    lines.push("");
    lines.push(`Remote sync repo: ${rawConfig.remote.repo}`);
  }

  return lines.join("\n");
}
