package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSyncAllHarnessesPinsUpdatesAndPrunes(t *testing.T) {
	home := tempDir(t)
	paths := ResolvePaths(home)

	// Pre-existing harness folders and machine-local settings, as on a machine already in use
	write(t, paths.Agy.CliSettings, `{"agentMode":"accept-edits","theme":"dark","permissions":{"allow":["command(custom-local)"]}}`)
	write(t, paths.Claude.SettingsJSON, `{"autoMode":{"soft_deny":["$defaults"]},"model":"opus","permissions":{"defaultMode":"acceptEdits","allow":["Bash(my-local-tool *)"]}}`)
	write(t, paths.Claude.UserConfigJSON, `{"mcpServers":{"hypervibe":{"type":"stdio","command":"node","args":["hv.js"],"env":{}}}}`)
	write(t, paths.Codex.ConfigToml, "model = \"gpt-5.4\"\n\n[mcp_servers.hypervibe-local]\ncommand = \"node\"\nargs = [\"hv.js\"]\n")

	// A local agent-setup-style personal pack, which needs no vibepack.json
	personalPack := filepath.Join(home, "my-agent-setup")
	write(t, filepath.Join(personalPack, "shared", "AGENTS.md"), "# Personal rules\n\nKeep answers concise.\n")
	write(t, filepath.Join(personalPack, "shared", "skills", "cross-review", "SKILL.md"), "# cross-review\n")

	config := createDefaultConfig([]string{"builtin:safe-git-github", "builtin:code-search-verify", "builtin:web-and-bugs", "local:" + personalPack})
	config.Mcps = []McpSpec{{Name: "context7", Transport: "npm", Package: "@upstash/context7-mcp", Version: "latest"}}
	must(t, saveUserConfig(paths, &config))

	fetcherV1 := mockFetcher(map[string]string{"mcp-server-fetch": "0.6.2", "context7-mcp": "1.4.0"})

	// Dry run should not touch harness files
	dry := v(runSync(paths, SyncOptions{DryRun: true, Fetcher: fetcherV1, Which: fakeWhich}))
	equal(t, dry.DetectedHarnesses, []string{"agy", "claude", "codex"})
	if len(dry.Actions) == 0 {
		t.Fatal("dry run reported nothing to do")
	}
	equal(t, pathExists(paths.Codex.ManagedRulesFile), false)

	report := v(runSync(paths, SyncOptions{Fetcher: fetcherV1, Which: fakeWhich}))
	equal(t, len(report.McpChanges), 2)

	// Claude and Codex are set to auto mode; local settings and unmanaged MCPs are preserved.
	// agy drops "auto" from settings.json on its next start, so its existing mode is left alone.
	equal(t, jget(t, paths.Agy.CliSettings, "agentMode"), any("accept-edits"))
	equal(t, jget(t, paths.Agy.CliSettings, "theme"), any("dark"))
	hasText(t, CompactJSON(jget(t, paths.Agy.CliSettings, "permissions", "allow")), `"command(custom-local)"`)

	equal(t, jget(t, paths.Claude.SettingsJSON, "permissions", "defaultMode"), any("auto"))
	equal(t, CompactJSON(jget(t, paths.Claude.SettingsJSON, "autoMode")), `{"soft_deny":["$defaults"]}`)
	hasText(t, CompactJSON(jget(t, paths.Claude.SettingsJSON, "permissions", "allow")), `"Bash(my-local-tool *)"`)

	if jget(t, paths.Claude.UserConfigJSON, "mcpServers", "hypervibe") == nil {
		t.Fatal("unmanaged Claude MCP server was removed")
	}
	pinned14 := `["-y","@upstash/context7-mcp@1.4.0"]`
	equal(t, CompactJSON(jget(t, paths.Claude.UserConfigJSON, "mcpServers", "context7", "args")), pinned14)
	// fetch has skipIfNative=["web-fetch"] so Claude skips it by default
	equal(t, jget(t, paths.Claude.UserConfigJSON, "mcpServers", "fetch"), nil)

	equal(t, CompactJSON(jget(t, paths.Agy.McpConfig, "mcpServers", "fetch", "args")), `["mcp-server-fetch==0.6.2"]`)
	equal(t, CompactJSON(jget(t, paths.Agy.McpConfig, "mcpServers", "context7", "args")), pinned14)

	codexToml := read(t, paths.Codex.ConfigToml)
	hasText(t, codexToml, "[mcp_servers.hypervibe-local]")
	// Auto mode for Codex: approvals go to its automatic reviewer, set at the top level
	reviewer, _ := readTopLevelTomlString(codexToml, "approvals_reviewer")
	equal(t, reviewer, "auto_review")
	if strings.Index(codexToml, "approvals_reviewer") >= strings.Index(codexToml, "[mcp_servers") {
		t.Fatal("approvals_reviewer is not at the top level")
	}
	equal(t, parseCodexMcpServer(codexToml, "fetch").Args, []string{"mcp-server-fetch==0.6.2"})
	equal(t, parseCodexMcpServer(codexToml, "context7").Args, []string{"-y", "@upstash/context7-mcp@1.4.0"})

	// Codex rules written as a regular file, not a symlink
	equal(t, isSymlink(paths.Codex.ManagedRulesFile), false)

	// Personal skill from the agent-setup-style pack linked everywhere
	for _, dir := range []string{paths.Agy.SkillsDir, paths.Claude.SkillsDir, paths.SharedSkillsDir} {
		equal(t, fileExists(filepath.Join(dir, "cross-review", "SKILL.md")), true, dir)
	}

	messages := doctorMessages(t, paths)
	has(t, messages, "pass: codex mode is auto (approvals go to automatic review)")
	if !strings.Contains(strings.Join(messages, "\n"), "warn: agy does not keep auto mode") {
		t.Fatalf("doctor did not warn about agy auto mode: %q", messages)
	}

	// A second sync has nothing left to change: no mode write that agy would undo
	resync := v(runSync(paths, offline))
	equal(t, actionsOn(resync, paths.Agy.CliSettings), 0)
	equal(t, actionsOn(resync, paths.Codex.ConfigToml), 0)

	// Sandbox network access is off unless the user's own config turns it on
	_, set := readTomlTableBoolean(read(t, paths.Codex.ConfigToml), "sandbox_workspace_write", "network_access")
	equal(t, set, false)
	if config.Guardrails == nil {
		config.Guardrails = &GuardrailPolicy{}
	}
	config.Guardrails.SandboxNetwork = boolPtr(true)
	must(t, saveUserConfig(paths, &config))
	v(runSync(paths, offline))
	networkToml := read(t, paths.Codex.ConfigToml)
	network, _ := readTomlTableBoolean(networkToml, "sandbox_workspace_write", "network_access")
	equal(t, network, true)
	sandboxMode, _ := readTopLevelTomlString(networkToml, "sandbox_mode")
	equal(t, sandboxMode, "workspace-write")
	equal(t, parseCodexMcpServer(networkToml, "fetch").Args, []string{"mcp-server-fetch==0.6.2"})
	has(t, doctorMessages(t, paths), "pass: codex sandbox can reach the network")
	equal(t, actionsOn(v(runSync(paths, offline)), paths.Codex.ConfigToml), 0)

	// An update bumps context7 to 1.5.0 across all 3 harnesses at once
	fetcherV2 := mockFetcher(map[string]string{"mcp-server-fetch": "0.6.2", "context7-mcp": "1.5.0"})
	update := v(runSync(paths, SyncOptions{Refresh: true, Fetcher: fetcherV2, Which: fakeWhich}))
	equal(t, update.McpChanges, []McpChange{{Name: "context7", PackageName: "@upstash/context7-mcp", From: "1.4.0", To: "1.5.0"}})
	pinned15 := `["-y","@upstash/context7-mcp@1.5.0"]`
	equal(t, CompactJSON(jget(t, paths.Agy.McpConfig, "mcpServers", "context7", "args")), pinned15)
	equal(t, CompactJSON(jget(t, paths.Claude.UserConfigJSON, "mcpServers", "context7", "args")), pinned15)
	equal(t, parseCodexMcpServer(read(t, paths.Codex.ConfigToml), "context7").Args, []string{"-y", "@upstash/context7-mcp@1.5.0"})

	// Removing context7 prunes it from all 3 harnesses without touching hypervibe
	config.Mcps = []McpSpec{}
	must(t, saveUserConfig(paths, &config))
	v(runSync(paths, offline))
	equal(t, jget(t, paths.Agy.McpConfig, "mcpServers", "context7"), nil)
	equal(t, jget(t, paths.Claude.UserConfigJSON, "mcpServers", "context7"), nil)
	if jget(t, paths.Claude.UserConfigJSON, "mcpServers", "hypervibe") == nil {
		t.Fatal("unmanaged Claude MCP server was removed")
	}
	if parseCodexMcpServer(read(t, paths.Codex.ConfigToml), "context7") != nil {
		t.Fatal("context7 was not pruned from Codex")
	}
}

func TestSyncReplacesALegacyAgentSetupUsingBuiltinPacksAlone(t *testing.T) {
	home := tempDir(t)
	paths := ResolvePaths(home)

	// An existing agent-setup checkout with its symlinks and Codex rules
	legacy := filepath.Join(home, "legacy-agent-setup")
	write(t, filepath.Join(legacy, "shared", "guidance", "bug-fixes.md"), "# old bug fixes\n")
	write(t, filepath.Join(legacy, "agy", "mcp_config.json"), `{"mcpServers":{"fetch":{"command":"uvx","args":["mcp-server-fetch"]}}}`)
	must(t, os.MkdirAll(paths.SharedAgentsDir, 0o755))
	must(t, os.Symlink(filepath.Join(legacy, "shared", "guidance"), paths.SharedGuidanceDir))
	must(t, os.MkdirAll(paths.Agy.ConfigDir, 0o755))
	must(t, os.Symlink(filepath.Join(legacy, "agy", "mcp_config.json"), paths.Agy.McpConfig))
	must(t, os.MkdirAll(paths.Claude.RootDir, 0o755))
	oldRules := filepath.Join(paths.Codex.RulesDir, "agent-setup.rules")
	write(t, oldRules, "# old codex rules\n")

	config := createDefaultConfig(nil)
	must(t, saveUserConfig(paths, &config))
	fetcher := mockFetcher(map[string]string{"mcp-server-fetch": "2026.12.5"})

	// Dry run succeeds without changing the legacy symlinks
	dry := v(runSync(paths, SyncOptions{DryRun: true, Fetcher: fetcher, Which: fakeWhich}))
	if len(dry.Actions) == 0 {
		t.Fatal("dry run reported nothing to do")
	}
	equal(t, isSymlink(paths.SharedGuidanceDir), true)
	equal(t, pathExists(oldRules), true)

	res := v(runSync(paths, SyncOptions{Fetcher: fetcher, Which: fakeWhich}))
	if res.BackupRoot == "" {
		t.Fatal("nothing was backed up")
	}

	// Legacy agent-setup.rules retired to backup; vibepack.rules active as a regular file
	equal(t, pathExists(oldRules), false)
	equal(t, fileExists(paths.Codex.ManagedRulesFile), true)
	equal(t, isSymlink(paths.Codex.ManagedRulesFile), false)

	// Bundled skills are copied to a stable place under ~/.config/vibepack/compiled/skills/
	target := v(os.Readlink(filepath.Join(paths.Claude.SkillsDir, "cross-review")))
	if !strings.HasPrefix(target, filepath.Join(paths.CompiledDir, "skills")) {
		t.Fatalf("cross-review links to %s", target)
	}
	for _, file := range []string{"cross-review/scripts/peer-review.sh", "product-design/SKILL.md", "visual-design/SKILL.md"} {
		equal(t, fileExists(filepath.Join(paths.Claude.SkillsDir, file)), true, file)
	}
	script := v(os.Stat(filepath.Join(paths.Claude.SkillsDir, "cross-review", "scripts", "peer-review.sh")))
	if script.Mode()&0o111 == 0 {
		t.Fatal("bundled script is not executable")
	}
	hasText(t, read(t, filepath.Join(paths.SharedGuidanceDir, "bug-fixes.md")), "Evidence for bug fixes")

	doctorMessages(t, paths)
}
