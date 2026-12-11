import fs from "node:fs";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import type { ComposedVibe, HarnessManagedState, PinnedMcp } from "../types.js";
import { compileMcpLauncher, shouldInstallMcpForHarness } from "../mcp/resolver.js";
import { compileAgyPermissions } from "../permissions/compiler.js";
import { readJsonFile, type BackupTracker } from "../utils/fs.js";
import {
  mergeJsonPermissions,
  syncRegularFile,
  syncSkillsDir,
  syncSymlink,
  upsertJsonMcpServers,
  type SyncAction
} from "./shared.js";

function toAgyMcpEntry(mcp: PinnedMcp): Record<string, unknown> {
  const launcher = compileMcpLauncher(mcp);
  if (launcher.kind === "http") {
    return {
      url: launcher.url,
      ...(launcher.env && Object.keys(launcher.env).length > 0 ? { env: launcher.env } : {})
    };
  }
  return {
    command: launcher.command,
    args: launcher.args,
    ...(launcher.env && Object.keys(launcher.env).length > 0 ? { env: launcher.env } : {})
  };
}

export function syncAgy(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[],
  prevState: HarnessManagedState | undefined,
  opts: { backup: BackupTracker; dryRun: boolean }
): { actions: SyncAction[]; state: HarnessManagedState } {
  const actions: SyncAction[] = [];
  const syncOpts = { homeDir: paths.homeDir, backup: opts.backup, dryRun: opts.dryRun };

  // 1. Rules -> compiled file symlinked into ~/.gemini/config/AGENTS.md
  const compiledRulesPath = path.join(paths.compiledDir, "agy.AGENTS.md");
  actions.push(...syncRegularFile(compiledRulesPath, vibe.rulesByHarness.agy, syncOpts));
  actions.push(...syncSymlink(compiledRulesPath, paths.agy.agentsMd, syncOpts));

  // 2. Skills -> ~/.gemini/config/skills/<name>
  const skillRes = syncSkillsDir(
    vibe.skills,
    paths.agy.skillsDir,
    prevState?.skillNames ?? [],
    syncOpts
  );
  actions.push(...skillRes.actions);

  // 3. MCPs -> ~/.gemini/config/mcp_config.json (in-place upsert, preserves unmanaged MCPs)
  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "agy"));
  const desiredMcps: Record<string, Record<string, unknown>> = {};
  for (const m of targetMcps) {
    desiredMcps[m.name] = toAgyMcpEntry(m);
  }
  const mcpRes = upsertJsonMcpServers(
    paths.agy.mcpConfig,
    desiredMcps,
    prevState?.mcpNames ?? [],
    { ...syncOpts, defaultFileMode: 0o644 }
  );
  actions.push(...mcpRes.actions);

  // 4. Auto mode + lightweight guardrails -> ~/.gemini/antigravity-cli/settings.json
  const compiledPerms = compileAgyPermissions(vibe.guardrails);
  const permRes = mergeJsonPermissions({
    settingsPath: paths.agy.cliSettings,
    modeField: "agentMode",
    desiredMode: compiledPerms.agentMode,
    upgradeFromModes: ["default", "accept-edits"],
    skipMode: !agyPersistsMode(compiledPerms.agentMode),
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

/**
 * agy accepts `"agentMode": "auto"` in settings.json but removes it on its next
 * start, so auto mode can only be requested per session (`agy --mode auto`).
 * Writing it would make every sync report a change that never sticks.
 */
export function agyPersistsMode(mode: string): boolean {
  return mode !== "auto";
}

export const AGY_AUTO_MODE_HINT =
  "agy does not keep auto mode in settings.json; start it with `agy --mode auto` (or a shell alias)";

export interface DoctorCheckResult {
  status: "pass" | "warn" | "fail";
  message: string;
}

export function checkAgy(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[]
): DoctorCheckResult[] {
  const results: DoctorCheckResult[] = [];
  const compiledRulesPath = path.join(paths.compiledDir, "agy.AGENTS.md");

  if (fs.existsSync(paths.agy.agentsMd)) {
    const content = fs.readFileSync(paths.agy.agentsMd, "utf8");
    if (content === vibe.rulesByHarness.agy) {
      results.push({ status: "pass", message: `agy rules synced (${compiledRulesPath})` });
    } else {
      results.push({ status: "fail", message: "agy AGENTS.md differs from compiled packs (run `npx vibepack sync`)" });
    }
  } else {
    results.push({ status: "fail", message: "agy AGENTS.md missing (run `npx vibepack sync`)" });
  }

  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "agy"));
  const mcpDoc = readJsonFile<{ mcpServers?: Record<string, unknown> }>(paths.agy.mcpConfig);
  for (const m of targetMcps) {
    const expected = toAgyMcpEntry(m);
    const actual = mcpDoc?.mcpServers?.[m.name];
    if (actual && JSON.stringify(actual) === JSON.stringify(expected)) {
      results.push({
        status: "pass",
        message: `agy MCP "${m.name}" pinned${m.resolvedVersion ? ` @ ${m.resolvedVersion}` : ""}`
      });
    } else {
      results.push({
        status: "fail",
        message: `agy MCP "${m.name}" missing or version drifted (run \`npx vibepack sync\`)`
      });
    }
  }

  const compiledPerms = compileAgyPermissions(vibe.guardrails);
  const settings = readJsonFile<{ agentMode?: string; permissions?: Record<string, string[]> }>(paths.agy.cliSettings);
  if (!settings) {
    results.push({ status: "fail", message: "agy settings.json missing (run `npx vibepack sync`)" });
  } else {
    if (!agyPersistsMode(compiledPerms.agentMode)) {
      results.push({ status: "warn", message: AGY_AUTO_MODE_HINT });
    } else if (settings.agentMode === compiledPerms.agentMode) {
      results.push({ status: "pass", message: `agy mode is ${settings.agentMode}` });
    } else {
      results.push({
        status: "fail",
        message: `agy mode is "${settings.agentMode ?? "unset"}" (expected "${compiledPerms.agentMode}")`
      });
    }

    const missingAsk = compiledPerms.ask.filter((r) => !(settings.permissions?.ask ?? []).includes(r));
    const missingAllow = compiledPerms.allow.filter((r) => !(settings.permissions?.allow ?? []).includes(r));
    if (missingAsk.length === 0 && missingAllow.length === 0) {
      results.push({ status: "pass", message: "agy guardrails synced" });
    } else {
      results.push({
        status: "fail",
        message: `agy missing ${missingAsk.length + missingAllow.length} guardrail rule(s) (run \`npx vibepack sync\`)`
      });
    }
  }

  return results;
}
