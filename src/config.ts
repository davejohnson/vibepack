import type { VibepackPaths } from "./paths.js";
import type { Lockfile, ManagedState, UserConfig } from "./types.js";
import { DEFAULT_BUILTIN_PACKS } from "./packs/builtins.js";
import { readJsonFile, writeJsonAtomic } from "./utils/fs.js";

export function createDefaultConfig(packs?: string[]): UserConfig {
  return {
    schemaVersion: 1,
    mode: "auto",
    packs: packs && packs.length > 0 ? packs : [...DEFAULT_BUILTIN_PACKS],
    mcps: []
  };
}

export function createEmptyLockfile(): Lockfile {
  return {
    schemaVersion: 1,
    packs: {},
    mcps: {}
  };
}

export function createEmptyState(): ManagedState {
  return {
    schemaVersion: 1,
    lastSyncedAt: new Date(0).toISOString(),
    harnesses: {},
    sharedSkills: [],
    sharedGuidance: []
  };
}

export function loadUserConfig(paths: VibepackPaths): UserConfig | null {
  return readJsonFile<UserConfig>(paths.configFile);
}

export function saveUserConfig(paths: VibepackPaths, config: UserConfig): void {
  writeJsonAtomic(paths.configFile, config, 0o644);
}

export function loadLockfile(paths: VibepackPaths): Lockfile {
  return readJsonFile<Lockfile>(paths.lockFile) ?? createEmptyLockfile();
}

export function saveLockfile(paths: VibepackPaths, lock: Lockfile): void {
  writeJsonAtomic(paths.lockFile, lock, 0o644);
}

export function loadState(paths: VibepackPaths): ManagedState {
  return readJsonFile<ManagedState>(paths.stateFile) ?? createEmptyState();
}

export function saveState(paths: VibepackPaths, state: ManagedState): void {
  writeJsonAtomic(paths.stateFile, state, 0o644);
}
