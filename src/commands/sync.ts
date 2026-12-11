import type { VibepackPaths } from "../paths.js";
import type { HarnessId, LoadedPack, LockedPack, Lockfile, ManagedState, PinnedMcp, UserConfig } from "../types.js";
import {
  loadLockfile,
  loadState,
  loadUserConfig,
  saveLockfile,
  saveState
} from "../config.js";
import { loadPacks } from "../packs/loader.js";
import { composeVibe } from "../packs/composer.js";
import { collectAllReferencedPacks, resolveActiveProfile, resolveEffectiveConfig } from "../profiles.js";
import { resolveMcps, type FetchLike } from "../mcp/resolver.js";
import { detectHarnesses } from "../harnesses/detect.js";
import { materializeBundledSkills, syncSharedLayer, type SyncAction } from "../harnesses/shared.js";
import { syncAgy } from "../harnesses/agy.js";
import { syncClaude } from "../harnesses/claude.js";
import { syncCodex } from "../harnesses/codex.js";
import { createBackupTracker } from "../utils/fs.js";

export interface SyncOptions {
  dryRun?: boolean;
  refresh?: boolean;
  offline?: boolean;
  /** Override profile for this sync ("default" or null = shared base; undefined = use state.activeProfile) */
  profile?: string | null;
  configOverride?: UserConfig;
  fetcher?: FetchLike;
  which?: (cmd: string) => string | null;
}

export interface SyncReport {
  dryRun: boolean;
  activeProfile?: string;
  detectedHarnesses: HarnessId[];
  packs: LoadedPack[];
  pinnedMcps: PinnedMcp[];
  packChanges: Array<{ id: string; from?: string; to: string }>;
  mcpChanges: Array<{ name: string; packageName?: string; from?: string; to: string }>;
  actions: SyncAction[];
  warnings: string[];
  backupRoot?: string;
}

export async function runSync(paths: VibepackPaths, options?: SyncOptions): Promise<SyncReport> {
  const dryRun = options?.dryRun ?? false;
  const refresh = options?.refresh ?? false;
  const offline = options?.offline ?? false;

  const rawConfig = options?.configOverride ?? loadUserConfig(paths);
  if (!rawConfig) {
    throw new Error(`No vibepack config found at ${paths.configFile}. Run \`npx vibepack init\` first.`);
  }

  const prevLock = loadLockfile(paths);
  const prevState = loadState(paths);
  const activeProfile = resolveActiveProfile(options?.profile, prevState.activeProfile);
  const { config, excludeMcps, excludePacks } = resolveEffectiveConfig(rawConfig, activeProfile);
  const backup = createBackupTracker(paths.backupBaseDir);

  // 1. Load packs (refreshing GitHub packs when requested), preserving lock entries for other profiles
  const allReferencedPacks = collectAllReferencedPacks(rawConfig);
  const packs: LoadedPack[] = [];
  const nextPackLocks: Record<string, LockedPack> = {};
  for (const [id, locked] of Object.entries(prevLock.packs)) {
    if (allReferencedPacks.has(id) || allReferencedPacks.has(locked.source)) {
      nextPackLocks[id] = locked;
    }
  }
  // Keep the pins of packs that other profiles reach only through an include.
  for (let added = true; added; ) {
    added = false;
    for (const [id, locked] of Object.entries(prevLock.packs)) {
      if (!nextPackLocks[id] && locked.includedBy && nextPackLocks[locked.includedBy]) {
        nextPackLocks[id] = locked;
        added = true;
      }
    }
  }
  const packChanges: Array<{ id: string; from?: string; to: string }> = [];

  const loadedPacks = loadPacks(config.packs, {
    homeDir: paths.homeDir,
    packsCacheDir: paths.packsCacheDir,
    lockfile: prevLock,
    refresh,
    exclude: excludePacks
  });
  for (const loaded of loadedPacks) {
    packs.push(loaded);

    const prev = prevLock.packs[loaded.id];
    const nextVersion = loaded.commit ? loaded.commit.slice(0, 7) : loaded.manifest.version;
    const prevVersion = prev?.commit ? prev.commit.slice(0, 7) : prev?.version;
    if (prevVersion !== nextVersion) {
      packChanges.push({ id: loaded.id, from: prevVersion, to: nextVersion });
    }
    nextPackLocks[loaded.id] = {
      source: loaded.source,
      version: loaded.manifest.version,
      commit: loaded.commit,
      ...(loaded.includedBy ? { includedBy: loaded.includedBy } : {}),
      updatedAt: new Date().toISOString()
    };
  }
  // Drop pins for packs that a pack loaded just now used to include and no longer does.
  const loadedIds = new Set(loadedPacks.map((p) => p.id));
  for (let removed = true; removed; ) {
    removed = false;
    for (const [id, locked] of Object.entries(nextPackLocks)) {
      if (!locked.includedBy || loadedIds.has(id)) continue;
      if (loadedIds.has(locked.includedBy) || !nextPackLocks[locked.includedBy]) {
        delete nextPackLocks[id];
        removed = true;
      }
    }
  }

  // 2. Compose rules, skills, guidance, guardrails, MCPs
  const vibe = composeVibe(config, packs, { excludeMcps });

  // 3. Resolve & pin exact MCP versions
  const mcpResolution = await resolveMcps(vibe.mcps, prevLock, {
    refresh,
    offline,
    fetcher: options?.fetcher
  });

  // 4. Detect installed harnesses
  const detections = detectHarnesses(paths, {
    which: options?.which,
    filter: config.harnesses
  });
  const activeHarnesses = detections.filter((d) => d.installed).map((d) => d.id);

  const actions: SyncAction[] = [];

  // 5. Materialize bundled skills into stable ~/.config/vibepack/compiled/skills so npx cache cleans never break links
  const materializedVibe = {
    ...vibe,
    skills: materializeBundledSkills(paths, vibe.skills, dryRun)
  };

  // Sync shared ~/.agents layer (guidance + skills)
  const sharedRes = syncSharedLayer(
    paths,
    materializedVibe.skills,
    materializedVibe.guidance,
    prevState.sharedSkills,
    prevState.sharedGuidance,
    { backup, dryRun }
  );
  actions.push(...sharedRes.actions);

  // 6. Sync each installed harness
  const nextHarnessesState: ManagedState["harnesses"] = { ...prevState.harnesses };

  for (const harness of activeHarnesses) {
    if (harness === "agy") {
      const res = syncAgy(paths, materializedVibe, mcpResolution.pinned, prevState.harnesses.agy, { backup, dryRun });
      actions.push(...res.actions);
      nextHarnessesState.agy = res.state;
    } else if (harness === "claude") {
      const res = syncClaude(paths, materializedVibe, mcpResolution.pinned, prevState.harnesses.claude, { backup, dryRun });
      actions.push(...res.actions);
      nextHarnessesState.claude = res.state;
    } else if (harness === "codex") {
      const res = syncCodex(paths, materializedVibe, mcpResolution.pinned, prevState.harnesses.codex, { backup, dryRun });
      actions.push(...res.actions);
      nextHarnessesState.codex = res.state;
    }
  }

  // 7. Persist lockfile + managed state (unless dry-run)
  if (!dryRun) {
    const nextLock: Lockfile = {
      schemaVersion: 1,
      packs: nextPackLocks,
      mcps: mcpResolution.updatedLocks
    };
    saveLockfile(paths, nextLock);

    const nextState: ManagedState = {
      schemaVersion: 1,
      lastSyncedAt: new Date().toISOString(),
      ...(activeProfile ? { activeProfile } : {}),
      harnesses: nextHarnessesState,
      sharedSkills: sharedRes.sharedSkills,
      sharedGuidance: sharedRes.sharedGuidance
    };
    saveState(paths, nextState);
  }

  return {
    dryRun,
    activeProfile,
    detectedHarnesses: activeHarnesses,
    packs,
    pinnedMcps: mcpResolution.pinned,
    packChanges,
    mcpChanges: mcpResolution.changes,
    actions,
    warnings: mcpResolution.warnings,
    backupRoot: backup.used ? backup.root : undefined
  };
}

export function formatSyncReport(report: SyncReport): string {
  const lines: string[] = [];
  const prefix = report.dryRun ? "[dry-run] " : "";

  if (report.activeProfile) {
    lines.push(`${prefix}Profile: ${report.activeProfile}`);
  }
  lines.push(
    `${prefix}Harnesses: ${report.detectedHarnesses.length > 0 ? report.detectedHarnesses.join(", ") : "(none detected)"}`
  );
  lines.push(`${prefix}Packs (${report.packs.length}): ${report.packs.map((p) => (p.includedBy ? `${p.id} (included by ${p.includedBy})` : p.id)).join(", ")}`);

  if (report.packChanges.length > 0) {
    lines.push("");
    lines.push("Pack changes:");
    for (const c of report.packChanges) {
      lines.push(`  - ${c.id}: ${c.from ?? "(new)"} -> ${c.to}`);
    }
  }

  if (report.mcpChanges.length > 0) {
    lines.push("");
    lines.push("MCP version pins:");
    for (const c of report.mcpChanges) {
      const label = c.packageName ? `${c.name} (${c.packageName})` : c.name;
      lines.push(`  - ${label}: ${c.from ?? "(new)"} -> ${c.to}`);
    }
  }

  if (report.actions.length > 0) {
    lines.push("");
    lines.push(`${prefix}Changes (${report.actions.length}):`);
    for (const act of report.actions) {
      lines.push(`  [${act.action}] ${act.detail}`);
    }
  } else {
    lines.push("");
    lines.push(`${prefix}Everything is already up to date.`);
  }

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const w of report.warnings) {
      lines.push(`  ! ${w}`);
    }
  }

  if (report.backupRoot) {
    lines.push("");
    lines.push(`Backups saved to ${report.backupRoot}`);
  }

  return lines.join("\n");
}
