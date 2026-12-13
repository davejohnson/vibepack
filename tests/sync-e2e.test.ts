import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePaths } from "../src/paths.js";
import { createDefaultConfig, saveUserConfig } from "../src/config.js";
import { runSync } from "../src/commands/sync.js";
import { runDoctor } from "../src/commands/doctor.js";
import { parseCodexMcpServer, readTomlTableBoolean, readTopLevelTomlString } from "../src/mcp/toml.js";
import type { FetchLike } from "../src/mcp/resolver.js";

const tmpDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibepack-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function mockRegistry(versions: Record<string, string>): FetchLike {
  return async (url: string) => {
    for (const [k, v] of Object.entries(versions)) {
      if (url.includes(encodeURIComponent(k)) || url.includes(k)) {
        return {
          ok: true,
          status: 200,
          json: async () => (url.includes("npmjs.org") ? { version: v } : { info: { version: v } })
        };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

describe("end-to-end sync, lockstep MCP updates, pruning, and agent-setup compatibility", () => {
  it("syncs all 3 harnesses, upgrades modes to auto, preserves local settings, pins MCPs, and passes doctor", async () => {
    const home = makeTempHome();
    const paths = resolvePaths(home);

    // Seed pre-existing harness dirs and machine-local settings (simulating an existing Mac/Linux box)
    fs.mkdirSync(path.dirname(paths.agy.cliSettings), { recursive: true });
    fs.writeFileSync(
      paths.agy.cliSettings,
      JSON.stringify({ agentMode: "accept-edits", theme: "dark", permissions: { allow: ["command(custom-local)"] } }, null, 2)
    );

    fs.mkdirSync(paths.claude.rootDir, { recursive: true });
    fs.writeFileSync(
      paths.claude.settingsJson,
      JSON.stringify({
        autoMode: { soft_deny: ["$defaults"] },
        model: "opus",
        permissions: { defaultMode: "acceptEdits", allow: ["Bash(my-local-tool *)"] }
      }, null, 2)
    );
    fs.writeFileSync(
      paths.claude.userConfigJson,
      JSON.stringify({ mcpServers: { hypervibe: { type: "stdio", command: "node", args: ["hv.js"], env: {} } } }, null, 2)
    );

    fs.mkdirSync(paths.codex.rootDir, { recursive: true });
    fs.writeFileSync(
      paths.codex.configToml,
      `model = "gpt-5.4"\n\n[mcp_servers.hypervibe-local]\ncommand = "node"\nargs = ["hv.js"]\n`
    );

    // Create a local agent-setup-style personal pack (no vibepack.json required!)
    const personalPackDir = path.join(home, "my-agent-setup");
    fs.mkdirSync(path.join(personalPackDir, "shared", "skills", "cross-review"), { recursive: true });
    fs.writeFileSync(path.join(personalPackDir, "shared", "AGENTS.md"), "# Personal rules\n\nKeep answers concise.\n");
    fs.writeFileSync(path.join(personalPackDir, "shared", "skills", "cross-review", "SKILL.md"), "# cross-review\n");

    const config = createDefaultConfig([
      "builtin:safe-git-github",
      "builtin:code-search-verify",
      "builtin:web-and-bugs",
      `local:${personalPackDir}`
    ]);
    config.mcps = [
      { name: "context7", transport: "npm", package: "@upstash/context7-mcp", version: "latest" }
    ];
    saveUserConfig(paths, config);

    const fetcherV1 = mockRegistry({ "mcp-server-fetch": "0.6.2", "context7-mcp": "1.4.0" });
    const fakeWhich = (cmd: string) => `/usr/local/bin/${cmd}`;

    // Dry run should not touch harness files
    const dryReport = await runSync(paths, { dryRun: true, fetcher: fetcherV1, which: fakeWhich });
    expect(dryReport.detectedHarnesses).toEqual(["agy", "claude", "codex"]);
    expect(dryReport.actions.length).toBeGreaterThan(0);
    expect(fs.existsSync(paths.codex.managedRulesFile)).toBe(false);

    // Real sync
    const syncReport = await runSync(paths, { fetcher: fetcherV1, which: fakeWhich });
    expect(syncReport.mcpChanges).toHaveLength(2);

    // Claude and Codex are set to auto mode; local settings & unmanaged MCPs are preserved.
    // agy drops "auto" from settings.json on its next start, so its existing mode is left alone.
    const agySettings = JSON.parse(fs.readFileSync(paths.agy.cliSettings, "utf8"));
    expect(agySettings.agentMode).toBe("accept-edits");
    expect(agySettings.theme).toBe("dark");
    expect(agySettings.permissions.allow).toContain("command(custom-local)");

    const claudeSettings = JSON.parse(fs.readFileSync(paths.claude.settingsJson, "utf8"));
    expect(claudeSettings.permissions.defaultMode).toBe("auto");
    expect(claudeSettings.autoMode).toEqual({ soft_deny: ["$defaults"] });
    expect(claudeSettings.permissions.allow).toContain("Bash(my-local-tool *)");

    const claudeUser = JSON.parse(fs.readFileSync(paths.claude.userConfigJson, "utf8"));
    expect(claudeUser.mcpServers.hypervibe).toBeDefined();
    expect(claudeUser.mcpServers.context7.args).toEqual(["-y", "@upstash/context7-mcp@1.4.0"]);
    // fetch has skipIfNative=["web-fetch"] so Claude skips it by default
    expect(claudeUser.mcpServers.fetch).toBeUndefined();

    // Agy and Codex both received exact pinned fetch@0.6.2 and context7@1.4.0
    const agyMcps = JSON.parse(fs.readFileSync(paths.agy.mcpConfig, "utf8")).mcpServers;
    expect(agyMcps.fetch.args).toEqual(["mcp-server-fetch==0.6.2"]);
    expect(agyMcps.context7.args).toEqual(["-y", "@upstash/context7-mcp@1.4.0"]);

    const codexToml = fs.readFileSync(paths.codex.configToml, "utf8");
    expect(codexToml).toContain("[mcp_servers.hypervibe-local]");
    // Auto mode for Codex: approvals go to its automatic reviewer, set at the top level
    expect(readTopLevelTomlString(codexToml, "approvals_reviewer")).toBe("auto_review");
    expect(codexToml.indexOf("approvals_reviewer")).toBeLessThan(codexToml.indexOf("[mcp_servers"));
    expect(parseCodexMcpServer(codexToml, "fetch")?.args).toEqual(["mcp-server-fetch==0.6.2"]);
    expect(parseCodexMcpServer(codexToml, "context7")?.args).toEqual(["-y", "@upstash/context7-mcp@1.4.0"]);

    // Codex rules written as a regular file, not a symlink
    expect(fs.lstatSync(paths.codex.managedRulesFile).isSymbolicLink()).toBe(false);

    // Personal skill from agent-setup-style pack linked everywhere
    expect(fs.existsSync(path.join(paths.agy.skillsDir, "cross-review", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(paths.claude.skillsDir, "cross-review", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(paths.sharedSkillsDir, "cross-review", "SKILL.md"))).toBe(true);

    // Doctor passes with 0 failures
    const docReport = await runDoctor(paths, { which: fakeWhich, skipCrossReviewModelCheck: true });
    expect(docReport.failed).toBe(0);
    const docMessages = docReport.sections.flatMap((s) => s.checks.map((c) => `${c.status}: ${c.message}`));
    expect(docMessages).toContain("pass: codex mode is auto (approvals go to automatic review)");
    expect(docMessages.some((m) => m.startsWith("warn: agy does not keep auto mode"))).toBe(true);

    // A second sync has nothing left to change: no mode write that agy would undo
    const resync = await runSync(paths, { offline: true, which: fakeWhich });
    expect(resync.actions.filter((a) => a.target === paths.agy.cliSettings)).toEqual([]);
    expect(resync.actions.filter((a) => a.target === paths.codex.configToml)).toEqual([]);

    // Sandbox network access is off unless the user's own config turns it on
    expect(readTomlTableBoolean(fs.readFileSync(paths.codex.configToml, "utf8"), "sandbox_workspace_write", "network_access")).toBeNull();
    config.guardrails = { ...config.guardrails, sandboxNetwork: true };
    saveUserConfig(paths, config);
    await runSync(paths, { offline: true, which: fakeWhich });
    const networkToml = fs.readFileSync(paths.codex.configToml, "utf8");
    expect(readTomlTableBoolean(networkToml, "sandbox_workspace_write", "network_access")).toBe(true);
    expect(readTopLevelTomlString(networkToml, "sandbox_mode")).toBe("workspace-write");
    expect(parseCodexMcpServer(networkToml, "fetch")?.args).toEqual(["mcp-server-fetch==0.6.2"]);
    const networkDoctor = await runDoctor(paths, { which: fakeWhich, skipCrossReviewModelCheck: true });
    expect(networkDoctor.failed).toBe(0);
    expect(networkDoctor.sections.flatMap((s) => s.checks.map((c) => `${c.status}: ${c.message}`)))
      .toContain("pass: codex sandbox can reach the network");
    const networkResync = await runSync(paths, { offline: true, which: fakeWhich });
    expect(networkResync.actions.filter((a) => a.target === paths.codex.configToml)).toEqual([]);

    // Lockstep update bumps context7 to 1.5.0 across all 3 harnesses at once
    const fetcherV2 = mockRegistry({ "mcp-server-fetch": "0.6.2", "context7-mcp": "1.5.0" });
    const updateReport = await runSync(paths, { refresh: true, fetcher: fetcherV2, which: fakeWhich });
    expect(updateReport.mcpChanges).toEqual([
      { name: "context7", packageName: "@upstash/context7-mcp", from: "1.4.0", to: "1.5.0" }
    ]);
    expect(JSON.parse(fs.readFileSync(paths.agy.mcpConfig, "utf8")).mcpServers.context7.args).toEqual([
      "-y",
      "@upstash/context7-mcp@1.5.0"
    ]);
    expect(JSON.parse(fs.readFileSync(paths.claude.userConfigJson, "utf8")).mcpServers.context7.args).toEqual([
      "-y",
      "@upstash/context7-mcp@1.5.0"
    ]);
    expect(parseCodexMcpServer(fs.readFileSync(paths.codex.configToml, "utf8"), "context7")?.args).toEqual([
      "-y",
      "@upstash/context7-mcp@1.5.0"
    ]);

    // Removing context7 prunes it cleanly from all 3 harnesses without touching hypervibe
    config.mcps = [];
    saveUserConfig(paths, config);
    await runSync(paths, { offline: true, which: fakeWhich });

    expect(JSON.parse(fs.readFileSync(paths.agy.mcpConfig, "utf8")).mcpServers.context7).toBeUndefined();
    const claudeAfter = JSON.parse(fs.readFileSync(paths.claude.userConfigJson, "utf8")).mcpServers;
    expect(claudeAfter.context7).toBeUndefined();
    expect(claudeAfter.hypervibe).toBeDefined();
    expect(parseCodexMcpServer(fs.readFileSync(paths.codex.configToml, "utf8"), "context7")).toBeNull();
  });

  it("replaces a legacy agent-setup cleanly using built-in packs alone (including bundled skills and guidance)", async () => {
    const home = makeTempHome();
    const paths = resolvePaths(home);

    // Simulate an existing agent-setup checkout and its symlinks + Codex rules
    const legacyRepo = path.join(home, "legacy-agent-setup");
    fs.mkdirSync(path.join(legacyRepo, "shared", "guidance"), { recursive: true });
    fs.writeFileSync(path.join(legacyRepo, "shared", "guidance", "bug-fixes.md"), "# old bug fixes\n");
    fs.mkdirSync(path.join(legacyRepo, "agy"), { recursive: true });
    fs.writeFileSync(
      path.join(legacyRepo, "agy", "mcp_config.json"),
      JSON.stringify({ mcpServers: { fetch: { command: "uvx", args: ["mcp-server-fetch"] } } })
    );

    fs.mkdirSync(paths.sharedAgentsDir, { recursive: true });
    fs.symlinkSync(path.join(legacyRepo, "shared", "guidance"), paths.sharedGuidanceDir);
    fs.mkdirSync(paths.agy.configDir, { recursive: true });
    fs.symlinkSync(path.join(legacyRepo, "agy", "mcp_config.json"), paths.agy.mcpConfig);
    fs.mkdirSync(paths.claude.rootDir, { recursive: true });
    fs.mkdirSync(paths.codex.rulesDir, { recursive: true });
    fs.writeFileSync(path.join(paths.codex.rulesDir, "agent-setup.rules"), "# old codex rules\n");

    // Default config uses ONLY built-in vibepack packs (no agent-setup repo needed!)
    const config = createDefaultConfig();
    saveUserConfig(paths, config);

    const fetcher = mockRegistry({ "mcp-server-fetch": "2026.12.5" });
    const fakeWhich = (cmd: string) => `/usr/local/bin/${cmd}`;

    // Dry run succeeds without mutating legacy symlinks
    const dry = await runSync(paths, { dryRun: true, fetcher, which: fakeWhich });
    expect(dry.actions.length).toBeGreaterThan(0);
    expect(fs.lstatSync(paths.sharedGuidanceDir).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(paths.codex.rulesDir, "agent-setup.rules"))).toBe(true);

    // Real sync takes over cleanly
    const res = await runSync(paths, { fetcher, which: fakeWhich });
    expect(res.backupRoot).toBeDefined();

    // Legacy agent-setup.rules retired to backup; vibepack.rules active as regular file
    expect(fs.existsSync(path.join(paths.codex.rulesDir, "agent-setup.rules"))).toBe(false);
    expect(fs.existsSync(paths.codex.managedRulesFile)).toBe(true);
    expect(fs.lstatSync(paths.codex.managedRulesFile).isSymbolicLink()).toBe(false);

    // Bundled skills materialized stably under ~/.config/vibepack/compiled/skills/
    const crossReviewTarget = fs.readlinkSync(path.join(paths.claude.skillsDir, "cross-review"));
    expect(crossReviewTarget.startsWith(path.join(paths.compiledDir, "skills"))).toBe(true);
    expect(fs.existsSync(path.join(paths.claude.skillsDir, "cross-review", "scripts", "peer-review.sh"))).toBe(true);
    expect(fs.existsSync(path.join(paths.claude.skillsDir, "product-design", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(paths.claude.skillsDir, "visual-design", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(paths.sharedGuidanceDir, "bug-fixes.md"))).toBe(true);
    expect(fs.readFileSync(path.join(paths.sharedGuidanceDir, "bug-fixes.md"), "utf8")).toContain("Evidence for bug fixes");

    // Doctor passes completely
    const doc = await runDoctor(paths, { which: fakeWhich, skipCrossReviewModelCheck: true });
    expect(doc.failed).toBe(0);
  });
});
