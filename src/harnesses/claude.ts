import fs from "node:fs";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import type { ComposedVibe, HarnessManagedState, PinnedMcp } from "../types.js";
import { compileMcpLauncher, shouldInstallMcpForHarness } from "../mcp/resolver.js";
import { compileClaudePermissions } from "../permissions/compiler.js";
import { readJsonFile, type BackupTracker } from "../utils/fs.js";
import type { DoctorCheckResult } from "./agy.js";
import {
  mergeJsonPermissions,
  syncRegularFile,
  syncSkillsDir,
  syncSymlink,
  upsertJsonMcpServers,
  type SyncAction
} from "./shared.js";

function toClaudeMcpEntry(mcp: PinnedMcp): Record<string, unknown> {
  const launcher = compileMcpLauncher(mcp);
  if (launcher.kind === "http") {
    return {
      type: "http",
      url: launcher.url,
      ...(launcher.env && Object.keys(launcher.env).length > 0 ? { env: launcher.env } : {})
    };
  }
  return {
    type: "stdio",
    command: launcher.command,
    args: launcher.args,
    env: launcher.env ?? {}
  };
}

export function syncClaude(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[],
  prevState: HarnessManagedState | undefined,
  opts: { backup: BackupTracker; dryRun: boolean }
): { actions: SyncAction[]; state: HarnessManagedState } {
  const actions: SyncAction[] = [];
  const syncOpts = { homeDir: paths.homeDir, backup: opts.backup, dryRun: opts.dryRun };

  // 1. Rules -> ~/.claude/CLAUDE.md
  const compiledRulesPath = path.join(paths.compiledDir, "claude.CLAUDE.md");
  actions.push(...syncRegularFile(compiledRulesPath, vibe.rulesByHarness.claude, syncOpts));
  actions.push(...syncSymlink(compiledRulesPath, paths.claude.claudeMd, syncOpts));

  // 2. Skills -> ~/.claude/skills/<name>
  const skillRes = syncSkillsDir(
    vibe.skills,
    paths.claude.skillsDir,
    prevState?.skillNames ?? [],
    syncOpts
  );
  actions.push(...skillRes.actions);

  // 3. MCPs -> ~/.claude.json user-scoped mcpServers (preserves hypervibe/hyperteam/etc.)
  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "claude"));
  const desiredMcps: Record<string, Record<string, unknown>> = {};
  for (const m of targetMcps) {
    desiredMcps[m.name] = toClaudeMcpEntry(m);
  }
  if (targetMcps.length > 0 || (prevState?.mcpNames.length ?? 0) > 0) {
    const mcpRes = upsertJsonMcpServers(
      paths.claude.userConfigJson,
      desiredMcps,
      prevState?.mcpNames ?? [],
      { ...syncOpts, defaultFileMode: 0o600 }
    );
    actions.push(...mcpRes.actions);
  }

  // 4. Auto mode + lightweight guardrails -> ~/.claude/settings.json
  const compiledPerms = compileClaudePermissions(vibe.guardrails);
  const permRes = mergeJsonPermissions({
    settingsPath: paths.claude.settingsJson,
    modeField: "permissions.defaultMode",
    desiredMode: compiledPerms.defaultMode,
    upgradeFromModes: ["default", "acceptEdits"],
    desiredAllow: compiledPerms.allow,
    desiredAsk: compiledPerms.ask,
    desiredDeny: compiledPerms.deny,
    prevState,
    dryRun: opts.dryRun,
    defaultFileMode: 0o600
  });
  actions.push(...permRes.actions);

  return {
    actions,
    state: {
      mcpNames: targetMcps.map((m) => m.name),
      permissionAllow: compiledPerms.allow,
      permissionAsk: compiledPerms.ask,
      permissionDeny: compiledPerms.deny,
      skillNames: skillRes.managedNames
    }
  };
}

export function checkClaude(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[]
): DoctorCheckResult[] {
  const results: DoctorCheckResult[] = [];

  if (fs.existsSync(paths.claude.claudeMd)) {
    const content = fs.readFileSync(paths.claude.claudeMd, "utf8");
    if (content === vibe.rulesByHarness.claude) {
      results.push({ status: "pass", message: "claude CLAUDE.md synced" });
    } else {
      results.push({ status: "fail", message: "claude CLAUDE.md differs from compiled packs (run `npx vibepack sync`)" });
    }
  } else {
    results.push({ status: "fail", message: "claude CLAUDE.md missing (run `npx vibepack sync`)" });
  }

  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "claude"));
  const userDoc = readJsonFile<{ mcpServers?: Record<string, unknown> }>(paths.claude.userConfigJson);
  for (const m of targetMcps) {
    const expected = toClaudeMcpEntry(m);
    const actual = userDoc?.mcpServers?.[m.name];
    if (actual && JSON.stringify(actual) === JSON.stringify(expected)) {
      results.push({
        status: "pass",
        message: `claude MCP "${m.name}" pinned${m.resolvedVersion ? ` @ ${m.resolvedVersion}` : ""}`
      });
    } else {
      results.push({
        status: "fail",
        message: `claude MCP "${m.name}" missing or version drifted (run \`npx vibepack sync\`)`
      });
    }
  }

  const compiledPerms = compileClaudePermissions(vibe.guardrails);
  const settings = readJsonFile<{ permissions?: { defaultMode?: string; allow?: string[]; ask?: string[] } }>(
    paths.claude.settingsJson
  );
  if (!settings) {
    results.push({ status: "fail", message: "claude settings.json missing (run `npx vibepack sync`)" });
  } else {
    if (settings.permissions?.defaultMode === compiledPerms.defaultMode) {
      results.push({ status: "pass", message: `claude mode is ${settings.permissions.defaultMode}` });
    } else {
      results.push({
        status: "fail",
        message: `claude mode is "${settings.permissions?.defaultMode ?? "unset"}" (expected "${compiledPerms.defaultMode}")`
      });
    }

    const missingAsk = compiledPerms.ask.filter((r) => !(settings.permissions?.ask ?? []).includes(r));
    const missingAllow = compiledPerms.allow.filter((r) => !(settings.permissions?.allow ?? []).includes(r));
    if (missingAsk.length === 0 && missingAllow.length === 0) {
      results.push({ status: "pass", message: "claude guardrails synced" });
    } else {
      results.push({
        status: "fail",
        message: `claude missing ${missingAsk.length + missingAllow.length} guardrail rule(s) (run \`npx vibepack sync\`)`
      });
    }
  }

  return results;
}
