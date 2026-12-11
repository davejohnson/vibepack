import fs from "node:fs";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import type { GuidanceEntry, HarnessManagedState, SkillEntry } from "../types.js";
import {
  backupPath,
  ensureDir,
  isSymlink,
  pathExists,
  readJsonFile,
  writeFileAtomic,
  writeJsonAtomic,
  type BackupTracker
} from "../utils/fs.js";

export interface SyncAction {
  target: string;
  action: "create" | "update" | "remove" | "backup" | "unchanged";
  detail: string;
}

export function syncSymlink(
  src: string,
  dst: string,
  opts: { homeDir: string; backup: BackupTracker; dryRun: boolean }
): SyncAction[] {
  const actions: SyncAction[] = [];

  if (isSymlink(dst)) {
    const current = fs.readlinkSync(dst);
    if (current === src) {
      return actions;
    }
    if (!opts.dryRun) {
      ensureDir(path.dirname(dst));
      fs.unlinkSync(dst);
      fs.symlinkSync(src, dst);
    }
    actions.push({
      target: dst,
      action: "update",
      detail: `relink ${dst} -> ${src} (was ${current})`
    });
    return actions;
  }

  if (pathExists(dst)) {
    const backed = backupPath(dst, opts.homeDir, opts.backup, opts.dryRun);
    actions.push({
      target: dst,
      action: "backup",
      detail: `backup ${dst} -> ${backed}`
    });
  }

  if (!opts.dryRun) {
    ensureDir(path.dirname(dst));
    fs.symlinkSync(src, dst);
  }
  actions.push({
    target: dst,
    action: "create",
    detail: `link ${dst} -> ${src}`
  });
  return actions;
}

export function syncRegularFile(
  dst: string,
  content: string,
  opts: { homeDir: string; backup: BackupTracker; dryRun: boolean; mode?: number }
): SyncAction[] {
  const actions: SyncAction[] = [];

  if (isSymlink(dst)) {
    if (!opts.dryRun) {
      fs.unlinkSync(dst);
      writeFileAtomic(dst, content, opts.mode ?? 0o644);
    }
    actions.push({
      target: dst,
      action: "update",
      detail: `replace symlink ${dst} with regular file`
    });
    return actions;
  }

  if (fs.existsSync(dst)) {
    const existing = fs.readFileSync(dst, "utf8");
    if (existing === content) {
      return actions;
    }
    if (!opts.dryRun) {
      writeFileAtomic(dst, content, opts.mode);
    }
    actions.push({
      target: dst,
      action: "update",
      detail: `update ${dst}`
    });
    return actions;
  }

  if (!opts.dryRun) {
    writeFileAtomic(dst, content, opts.mode ?? 0o644);
  }
  actions.push({
    target: dst,
    action: "create",
    detail: `write ${dst}`
  });
  return actions;
}

export function syncSkillsDir(
  skills: SkillEntry[],
  targetDir: string,
  previouslyManaged: string[],
  opts: { homeDir: string; backup: BackupTracker; dryRun: boolean }
): { actions: SyncAction[]; managedNames: string[] } {
  const actions: SyncAction[] = [];
  if (!opts.dryRun) ensureDir(targetDir);

  const desiredNames = new Set(skills.map((s) => s.name));
  for (const skill of skills) {
    actions.push(...syncSymlink(skill.sourceDir, path.join(targetDir, skill.name), opts));
  }

  // Prune skills that were previously managed by vibepack and are now removed
  for (const oldName of previouslyManaged) {
    if (desiredNames.has(oldName)) continue;
    const oldPath = path.join(targetDir, oldName);
    if (isSymlink(oldPath)) {
      if (!opts.dryRun) fs.unlinkSync(oldPath);
      actions.push({
        target: oldPath,
        action: "remove",
        detail: `remove obsolete skill link ${oldPath}`
      });
    }
  }

  return {
    actions,
    managedNames: skills.map((s) => s.name)
  };
}

export function syncDirectoryCopy(
  srcDir: string,
  dstDir: string,
  dryRun: boolean,
  options?: { followLinks?: boolean }
): void {
  if (dryRun) return;
  fs.rmSync(dstDir, { recursive: true, force: true });
  ensureDir(path.dirname(dstDir));
  fs.cpSync(srcDir, dstDir, {
    recursive: true,
    preserveTimestamps: true,
    dereference: options?.followLinks ?? false
  });
}

/**
 * A pack that vibepack downloads (built-in or from GitHub) is installed from a
 * copy taken when a sync succeeds. Nothing installed points into a download,
 * so fetching a newer version changes nothing until that version has loaded.
 * A pack on your own disk stays linked, so your edits show up straight away.
 */
function isDownloadedPack(sourcePack: string): boolean {
  return sourcePack.startsWith("builtin:") || sourcePack.startsWith("gh:");
}

export function materializeBundledSkills(
  paths: VibepackPaths,
  skills: SkillEntry[],
  dryRun: boolean
): SkillEntry[] {
  const compiledSkillsRoot = path.join(paths.compiledDir, "skills");
  return skills.map((skill) => {
    if (!isDownloadedPack(skill.sourcePack)) {
      return skill;
    }
    const stableDir = path.join(compiledSkillsRoot, skill.name);
    // Links inside a downloaded skill were checked to stay inside its repository; copy what they point at.
    syncDirectoryCopy(skill.sourceDir, stableDir, dryRun, { followLinks: skill.sourcePack.startsWith("gh:") });
    return {
      ...skill,
      sourceDir: stableDir
    };
  });
}

/**
 * True when writing or removing `relativePath` under the guidance folder stays
 * inside that folder: the name does not climb out, and no folder on the way
 * is a link to somewhere else. The file itself may be a link; it is replaced,
 * never written through.
 */
export function guidanceTargetIsInside(guidanceDir: string, relativePath: string): boolean {
  if (typeof relativePath !== "string" || relativePath === "" || path.isAbsolute(relativePath)) return false;
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => part === "" || part === "." || part === "..")) return false;
  const root = fs.existsSync(guidanceDir) ? fs.realpathSync(guidanceDir) : path.resolve(guidanceDir);
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) return true;
    const real = fs.realpathSync(dir);
    if (real !== dir) return false;
  }
  return true;
}

export function syncSharedLayer(
  paths: VibepackPaths,
  skills: SkillEntry[],
  guidance: GuidanceEntry[],
  prevSharedSkills: string[],
  prevSharedGuidance: string[],
  opts: { backup: BackupTracker; dryRun: boolean }
): { actions: SyncAction[]; sharedSkills: string[]; sharedGuidance: string[] } {
  const actions: SyncAction[] = [];
  const syncOpts = { homeDir: paths.homeDir, backup: opts.backup, dryRun: opts.dryRun };

  // Handle legacy ~/.agents/guidance symlink (e.g. from agent-setup) by replacing cleanly
  const hadLegacyGuidanceSymlink = isSymlink(paths.sharedGuidanceDir);
  if (hadLegacyGuidanceSymlink) {
    const backed = backupPath(paths.sharedGuidanceDir, paths.homeDir, opts.backup, opts.dryRun);
    actions.push({
      target: paths.sharedGuidanceDir,
      action: "backup",
      detail: `backup legacy guidance symlink ${paths.sharedGuidanceDir} -> ${backed}`
    });
  }

  if (!opts.dryRun) ensureDir(paths.sharedGuidanceDir);

  const desiredGuidance = new Set<string>();
  for (const entry of guidance) {
    desiredGuidance.add(entry.relativePath);
    const dst = path.join(paths.sharedGuidanceDir, entry.relativePath);
    const content =
      entry.content !== undefined
        ? `${entry.content.trimEnd()}\n`
        : entry.sourcePath && isDownloadedPack(entry.sourcePack)
          ? fs.readFileSync(entry.sourcePath, "utf8")
          : undefined;
    if (!guidanceTargetIsInside(paths.sharedGuidanceDir, entry.relativePath)) {
      throw new Error(
        `Guidance "${entry.relativePath}" from ${entry.sourcePack} would be written outside the guidance folder (${paths.sharedGuidanceDir}). A folder on the way there is a link to somewhere else, or the name climbs out of the folder. Nothing was written.`
      );
    }

    if (hadLegacyGuidanceSymlink && opts.dryRun) {
      actions.push({
        target: dst,
        action: "create",
        detail: content !== undefined ? `write ${dst}` : `link ${dst} -> ${entry.sourcePath}`
      });
      continue;
    }

    if (content !== undefined) {
      actions.push(...syncRegularFile(dst, content, syncOpts));
    } else if (entry.sourcePath) {
      actions.push(...syncSymlink(entry.sourcePath, dst, syncOpts));
    }
  }

  for (const oldRel of prevSharedGuidance) {
    if (desiredGuidance.has(oldRel)) continue;
    const oldPath = path.join(paths.sharedGuidanceDir, oldRel);
    // A record written by an older version, or edited by hand, is not trusted to name a file to delete.
    if (!guidanceTargetIsInside(paths.sharedGuidanceDir, oldRel)) continue;
    if (pathExists(oldPath)) {
      if (!opts.dryRun) fs.rmSync(oldPath, { force: true });
      actions.push({
        target: oldPath,
        action: "remove",
        detail: `remove obsolete guidance ${oldPath}`
      });
    }
  }

  const skillRes = syncSkillsDir(skills, paths.sharedSkillsDir, prevSharedSkills, syncOpts);
  actions.push(...skillRes.actions);

  return {
    actions,
    sharedSkills: skillRes.managedNames,
    sharedGuidance: Array.from(desiredGuidance).sort()
  };
}

export interface JsonPermissionMergeInput {
  settingsPath: string;
  modeField: "agentMode" | "permissions.defaultMode";
  desiredMode: string;
  upgradeFromModes: string[];
  /** Leave the mode field alone (the harness does not keep this mode in its settings file). */
  skipMode?: boolean;
  desiredAllow: string[];
  desiredAsk: string[];
  desiredDeny: string[];
  prevState?: HarnessManagedState;
  dryRun: boolean;
  defaultFileMode?: number;
}

export function mergeJsonPermissions(input: JsonPermissionMergeInput): {
  actions: SyncAction[];
  added: number;
  removed: number;
  modeUpdated: boolean;
} {
  const actions: SyncAction[] = [];
  const doc: Record<string, unknown> = readJsonFile<Record<string, unknown>>(input.settingsPath) ?? {};
  const perms = (typeof doc.permissions === "object" && doc.permissions !== null
    ? { ...(doc.permissions as Record<string, unknown>) }
    : {}) as Record<string, unknown>;

  let modeUpdated = false;
  if (input.skipMode) {
    // Mode is not written; permissions are still merged below.
  } else if (input.modeField === "agentMode") {
    const cur = doc.agentMode as string | undefined;
    if (!cur || input.upgradeFromModes.includes(cur)) {
      if (cur !== input.desiredMode) {
        doc.agentMode = input.desiredMode;
        modeUpdated = true;
      }
    }
  } else {
    const cur = perms.defaultMode as string | undefined;
    if (!cur || input.upgradeFromModes.includes(cur)) {
      if (cur !== input.desiredMode) {
        perms.defaultMode = input.desiredMode;
        modeUpdated = true;
      }
    }
  }

  let added = 0;
  let removed = 0;

  const lists: Array<{
    key: "allow" | "ask" | "deny";
    desired: string[];
    prev: string[];
  }> = [
    { key: "allow", desired: input.desiredAllow, prev: input.prevState?.permissionAllow ?? [] },
    { key: "ask", desired: input.desiredAsk, prev: input.prevState?.permissionAsk ?? [] },
    { key: "deny", desired: input.desiredDeny, prev: input.prevState?.permissionDeny ?? [] }
  ];

  for (const { key, desired, prev } of lists) {
    const desiredSet = new Set(desired);
    const pruneSet = new Set(prev.filter((item) => !desiredSet.has(item)));
    const current = Array.isArray(perms[key]) ? [...(perms[key] as string[])] : [];

    const afterPrune = current.filter((item) => {
      if (pruneSet.has(item)) {
        removed += 1;
        return false;
      }
      return true;
    });

    const existingSet = new Set(afterPrune);
    for (const item of desired) {
      if (!existingSet.has(item)) {
        afterPrune.push(item);
        existingSet.add(item);
        added += 1;
      }
    }

    if (afterPrune.length > 0 || perms[key] !== undefined) {
      perms[key] = afterPrune;
    }
  }

  doc.permissions = perms;

  const existed = fs.existsSync(input.settingsPath);
  if (modeUpdated || added > 0 || removed > 0 || !existed) {
    if (!input.dryRun) {
      writeJsonAtomic(input.settingsPath, doc, input.defaultFileMode ?? 0o600);
    }
    const parts: string[] = [];
    if (modeUpdated) parts.push(`mode=${input.desiredMode}`);
    if (added > 0) parts.push(`+${added} rule(s)`);
    if (removed > 0) parts.push(`-${removed} obsolete rule(s)`);
    actions.push({
      target: input.settingsPath,
      action: existed ? "update" : "create",
      detail: `merge permissions in ${input.settingsPath} (${parts.join(", ") || "initialize"})`
    });
  }

  return { actions, added, removed, modeUpdated };
}

export function upsertJsonMcpServers(
  filePath: string,
  desiredServers: Record<string, Record<string, unknown>>,
  prevManagedNames: string[],
  opts: { homeDir: string; backup: BackupTracker; dryRun: boolean; defaultFileMode?: number }
): { actions: SyncAction[]; added: string[]; updated: string[]; removed: string[] } {
  const actions: SyncAction[] = [];

  // If filePath is a symlink (e.g. legacy agent-setup symlink to mcp_config.json), copy/backup before writing
  let doc: Record<string, unknown> = {};
  if (isSymlink(filePath)) {
    try {
      doc = readJsonFile<Record<string, unknown>>(filePath) ?? {};
    } catch {
      doc = {};
    }
    const backed = backupPath(filePath, opts.homeDir, opts.backup, opts.dryRun);
    actions.push({
      target: filePath,
      action: "backup",
      detail: `replace symlink ${filePath} (backed up to ${backed})`
    });
  } else if (fs.existsSync(filePath)) {
    doc = readJsonFile<Record<string, unknown>>(filePath) ?? {};
  }

  const existingServers =
    typeof doc.mcpServers === "object" && doc.mcpServers !== null
      ? { ...(doc.mcpServers as Record<string, unknown>) }
      : {};

  const desiredNames = new Set(Object.keys(desiredServers));
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];

  for (const oldName of prevManagedNames) {
    if (!desiredNames.has(oldName) && oldName in existingServers) {
      delete existingServers[oldName];
      removed.push(oldName);
    }
  }

  for (const [name, config] of Object.entries(desiredServers)) {
    const prev = existingServers[name];
    if (prev === undefined) {
      existingServers[name] = config;
      added.push(name);
    } else if (JSON.stringify(prev) !== JSON.stringify(config)) {
      existingServers[name] = config;
      updated.push(name);
    }
  }

  const existed = fs.existsSync(filePath);
  if (added.length > 0 || updated.length > 0 || removed.length > 0 || actions.length > 0) {
    doc.mcpServers = existingServers;
    if (!opts.dryRun) {
      writeJsonAtomic(filePath, doc, opts.defaultFileMode);
    }
    const summary: string[] = [];
    if (added.length) summary.push(`+${added.join(",")}`);
    if (updated.length) summary.push(`~${updated.join(",")}`);
    if (removed.length) summary.push(`-${removed.join(",")}`);
    actions.push({
      target: filePath,
      action: existed ? "update" : "create",
      detail: `sync MCP servers in ${filePath} (${summary.join(" ") || "rewrite"})`
    });
  }

  return { actions, added, updated, removed };
}
