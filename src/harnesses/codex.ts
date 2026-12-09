import fs from "node:fs";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import type { ComposedVibe, HarnessManagedState, PinnedMcp } from "../types.js";
import { compileMcpLauncher, shouldInstallMcpForHarness, type CompiledMcpLauncher } from "../mcp/resolver.js";
import { parseCodexMcpServer, upsertCodexConfigToml } from "../mcp/toml.js";
import { compileCodexRules } from "../permissions/compiler.js";
import { backupPath, isSymlink, pathExists, writeFileAtomic, type BackupTracker } from "../utils/fs.js";
import type { DoctorCheckResult } from "./agy.js";
import { syncRegularFile, syncSymlink, type SyncAction } from "./shared.js";

export function syncCodex(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[],
  prevState: HarnessManagedState | undefined,
  opts: { backup: BackupTracker; dryRun: boolean }
): { actions: SyncAction[]; state: HarnessManagedState } {
  const actions: SyncAction[] = [];
  const syncOpts = { homeDir: paths.homeDir, backup: opts.backup, dryRun: opts.dryRun };

  // 1. Rules -> ~/.codex/AGENTS.md
  const compiledRulesPath = path.join(paths.compiledDir, "codex.AGENTS.md");
  actions.push(...syncRegularFile(compiledRulesPath, vibe.rulesByHarness.codex, syncOpts));
  actions.push(...syncSymlink(compiledRulesPath, paths.codex.agentsMd, syncOpts));

  // 2. Guidance compatibility symlink for bug-fixes.md if present in shared guidance
  const bugFixesShared = path.join(paths.sharedGuidanceDir, "bug-fixes.md");
  if (vibe.guidance.some((g) => g.relativePath === "bug-fixes.md")) {
    actions.push(...syncSymlink(bugFixesShared, path.join(paths.codex.guidanceDir, "bug-fixes.md"), syncOpts));
  }

  // 3. Guardrail rules -> regular file at ~/.codex/rules/vibepack.rules (Codex ignores symlinks!)
  const compiledRulesText = compileCodexRules(vibe.guardrails);
  actions.push(...syncRegularFile(paths.codex.managedRulesFile, compiledRulesText, syncOpts));

  // Retiring legacy agent-setup.rules so Codex doesn't evaluate duplicate rules
  const legacyAgentSetupRules = path.join(paths.codex.rulesDir, "agent-setup.rules");
  if (pathExists(legacyAgentSetupRules)) {
    const backed = backupPath(legacyAgentSetupRules, paths.homeDir, opts.backup, opts.dryRun);
    actions.push({
      target: legacyAgentSetupRules,
      action: "backup",
      detail: `retire legacy ${legacyAgentSetupRules} -> ${backed}`
    });
  }

  // 4. MCPs -> surgical upsert into ~/.codex/config.toml (preserves unmanaged servers & tool approvals)
  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "codex"));
  const desiredLaunchers: Record<string, CompiledMcpLauncher> = {};
  for (const m of targetMcps) {
    desiredLaunchers[m.name] = compileMcpLauncher(m);
  }

  const existingToml = fs.existsSync(paths.codex.configToml)
    ? fs.readFileSync(paths.codex.configToml, "utf8")
    : "";
  const tomlRes = upsertCodexConfigToml(existingToml, desiredLaunchers, prevState?.mcpNames ?? []);

  const existed = fs.existsSync(paths.codex.configToml);
  if (tomlRes.added.length > 0 || tomlRes.updated.length > 0 || tomlRes.removed.length > 0) {
    if (!opts.dryRun) {
      writeFileAtomic(paths.codex.configToml, tomlRes.content, 0o600);
    }
    const summary: string[] = [];
    if (tomlRes.added.length) summary.push(`+${tomlRes.added.join(",")}`);
    if (tomlRes.updated.length) summary.push(`~${tomlRes.updated.join(",")}`);
    if (tomlRes.removed.length) summary.push(`-${tomlRes.removed.join(",")}`);
    actions.push({
      target: paths.codex.configToml,
      action: existed ? "update" : "create",
      detail: `sync MCP servers in ${paths.codex.configToml} (${summary.join(" ")})`
    });
  }

  return {
    actions,
    state: {
      mcpNames: targetMcps.map((m) => m.name),
      permissionAllow: [],
      permissionAsk: [],
      permissionDeny: [],
      skillNames: vibe.skills.map((s) => s.name)
    }
  };
}

export function checkCodex(
  paths: VibepackPaths,
  vibe: ComposedVibe,
  pinnedMcps: PinnedMcp[]
): DoctorCheckResult[] {
  const results: DoctorCheckResult[] = [];

  if (fs.existsSync(paths.codex.agentsMd)) {
    const content = fs.readFileSync(paths.codex.agentsMd, "utf8");
    if (content === vibe.rulesByHarness.codex) {
      results.push({ status: "pass", message: "codex AGENTS.md synced" });
    } else {
      results.push({ status: "fail", message: "codex AGENTS.md differs from compiled packs (run `npx vibepack sync`)" });
    }
  } else {
    results.push({ status: "fail", message: "codex AGENTS.md missing (run `npx vibepack sync`)" });
  }

  const expectedRules = compileCodexRules(vibe.guardrails);
  if (isSymlink(paths.codex.managedRulesFile)) {
    results.push({ status: "fail", message: "codex vibepack.rules is a symlink (Codex ignores symlinked .rules files)" });
  } else if (!fs.existsSync(paths.codex.managedRulesFile)) {
    results.push({ status: "fail", message: "codex vibepack.rules missing (run `npx vibepack sync`)" });
  } else if (fs.readFileSync(paths.codex.managedRulesFile, "utf8") === expectedRules) {
    results.push({ status: "pass", message: "codex guardrails synced (regular file)" });
  } else {
    results.push({ status: "fail", message: "codex vibepack.rules differs from compiled guardrails (run `npx vibepack sync`)" });
  }

  const targetMcps = pinnedMcps.filter((m) => shouldInstallMcpForHarness(m, "codex"));
  const tomlText = fs.existsSync(paths.codex.configToml)
    ? fs.readFileSync(paths.codex.configToml, "utf8")
    : "";
  for (const m of targetMcps) {
    const expected = compileMcpLauncher(m);
    const parsed = parseCodexMcpServer(tomlText, m.name);
    const matches =
      parsed !== null &&
      (expected.kind === "http"
        ? parsed.url === expected.url
        : parsed.command === expected.command && JSON.stringify(parsed.args ?? []) === JSON.stringify(expected.args));
    if (matches) {
      results.push({
        status: "pass",
        message: `codex MCP "${m.name}" pinned${m.resolvedVersion ? ` @ ${m.resolvedVersion}` : ""}`
      });
    } else {
      results.push({
        status: "fail",
        message: `codex MCP "${m.name}" missing or version drifted in config.toml (run \`npx vibepack sync\`)`
      });
    }
  }

  return results;
}
