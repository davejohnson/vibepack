package app

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type CheckResult struct {
	Status  string // pass, warn or fail
	Message string
}

type HarnessSync struct {
	Actions []SyncAction
	State   HarnessManagedState
}

func mcpsFor(pinned []PinnedMcp, harness HarnessID) []PinnedMcp {
	out := []PinnedMcp{}
	for _, m := range pinned {
		if shouldInstallMcpForHarness(m.McpSpec, harness) {
			out = append(out, m)
		}
	}
	return out
}

func mcpNames(mcps []PinnedMcp) []string {
	names := make([]string, len(mcps))
	for i, m := range mcps {
		names[i] = m.Name
	}
	return names
}

func pinnedLabel(m PinnedMcp) string {
	if m.ResolvedVersion != "" {
		return " @ " + m.ResolvedVersion
	}
	return ""
}

func prevOrEmpty(prev *HarnessManagedState) HarnessManagedState {
	if prev == nil {
		return HarnessManagedState{}
	}
	return *prev
}

// syncRulesFile writes a harness's composed rules under compiled/ and links the harness's own rules file to it.
func syncRulesFile(compiledPath, content, linkPath string, opts SyncOpts) ([]SyncAction, error) {
	actions, err := syncRegularFile(compiledPath, content, opts)
	if err != nil {
		return nil, err
	}
	linked, err := syncSymlink(compiledPath, linkPath, opts)
	return append(actions, linked...), err
}

func checkRulesFile(path, expected, passMessage, label string) CheckResult {
	content, err := os.ReadFile(path)
	switch {
	case err != nil:
		return CheckResult{"fail", fmt.Sprintf("%s missing (%s)", label, syncHint)}
	case string(content) == expected:
		return CheckResult{"pass", passMessage}
	}
	return CheckResult{"fail", fmt.Sprintf("%s differs from compiled packs (%s)", label, syncHint)}
}

func countMissing(want []string, have []string) int {
	missing := 0
	for _, rule := range want {
		if !contains(have, rule) {
			missing++
		}
	}
	return missing
}

// ---- Claude Code ----

func toClaudeMcpEntry(mcp PinnedMcp) (*OMap, error) {
	launcher, err := compileMcpLauncher(mcp)
	if err != nil {
		return nil, err
	}
	entry := NewOMap()
	if launcher.Kind == "http" {
		entry.Set("type", "http")
		entry.Set("url", launcher.URL)
		if launcher.Env.Len() > 0 {
			entry.Set("env", envToOMap(launcher.Env))
		}
		return entry, nil
	}
	entry.Set("type", "stdio")
	entry.Set("command", launcher.Command)
	entry.Set("args", stringsToAny(launcher.Args))
	entry.Set("env", envToOMap(launcher.Env))
	return entry, nil
}

func namedServers(mcps []PinnedMcp, toEntry func(PinnedMcp) (*OMap, error)) ([]NamedServer, error) {
	out := []NamedServer{}
	for _, m := range mcps {
		entry, err := toEntry(m)
		if err != nil {
			return nil, err
		}
		out = append(out, NamedServer{m.Name, entry})
	}
	return out, nil
}

func syncClaude(paths Paths, vibe ComposedVibe, pinned []PinnedMcp, prevState *HarnessManagedState, backup *BackupTracker, dryRun bool) (HarnessSync, error) {
	opts := SyncOpts{HomeDir: paths.HomeDir, Backup: backup, DryRun: dryRun}
	prev := prevOrEmpty(prevState)

	// Rules: ~/.claude/CLAUDE.md
	actions, err := syncRulesFile(filepath.Join(paths.CompiledDir, "claude.CLAUDE.md"), vibe.RulesByHarness["claude"], paths.Claude.ClaudeMd, opts)
	if err != nil {
		return HarnessSync{}, err
	}

	// Skills: ~/.claude/skills/<name>
	skillActions, managedSkills, err := syncSkillsDir(vibe.Skills, paths.Claude.SkillsDir, prev.SkillNames, opts)
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, skillActions...)

	// MCP servers: the user-scoped mcpServers in ~/.claude.json, leaving other servers alone
	target := mcpsFor(pinned, "claude")
	if len(target) > 0 || len(prev.McpNames) > 0 {
		servers, err := namedServers(target, toClaudeMcpEntry)
		if err != nil {
			return HarnessSync{}, err
		}
		mcpOpts := opts
		mcpOpts.Mode = 0o600
		mcpActions, err := upsertJSONMcpServers(paths.Claude.UserConfigJSON, servers, prev.McpNames, mcpOpts)
		if err != nil {
			return HarnessSync{}, err
		}
		actions = append(actions, mcpActions...)
	}

	// Mode and guardrails: ~/.claude/settings.json
	perms := compileClaudePermissions(vibe.Guardrails.Policy())
	permActions, err := mergeJSONPermissions(PermissionMergeInput{
		SettingsPath: paths.Claude.SettingsJSON, ModeField: "permissions.defaultMode",
		DesiredMode: perms.DefaultMode, UpgradeFromModes: []string{"default", "acceptEdits"},
		DesiredAllow: perms.Allow, DesiredAsk: perms.Ask, DesiredDeny: perms.Deny,
		PrevState: prevState, DryRun: dryRun,
	})
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, permActions...)

	return HarnessSync{Actions: actions, State: HarnessManagedState{
		McpNames: mcpNames(target), PermissionAllow: perms.Allow, PermissionAsk: perms.Ask, PermissionDeny: perms.Deny, SkillNames: managedSkills,
	}}, nil
}

func checkJSONMcps(harness string, target []PinnedMcp, filePath string, toEntry func(PinnedMcp) (*OMap, error)) []CheckResult {
	results := []CheckResult{}
	doc, err := readJSONObject(filePath)
	if err != nil {
		doc = NewOMap()
	}
	servers := doc.GetMap("mcpServers")
	for _, m := range target {
		expected, err := toEntry(m)
		var actual any
		if servers != nil {
			actual, _ = servers.Get(m.Name)
		}
		if err == nil && actual != nil && CompactJSON(actual) == CompactJSON(expected) {
			results = append(results, CheckResult{"pass", fmt.Sprintf(`%s MCP "%s" pinned%s`, harness, m.Name, pinnedLabel(m))})
		} else {
			results = append(results, CheckResult{"fail", fmt.Sprintf(`%s MCP "%s" missing or version drifted (%s)`, harness, m.Name, syncHint)})
		}
	}
	return results
}

func checkGuardrailLists(harness string, settings *OMap, wantAsk, wantAllow []string) CheckResult {
	perms := settings.GetMap("permissions")
	if perms == nil {
		perms = NewOMap()
	}
	missing := countMissing(wantAsk, perms.GetStrings("ask")) + countMissing(wantAllow, perms.GetStrings("allow"))
	if missing == 0 {
		return CheckResult{"pass", harness + " guardrails synced"}
	}
	return CheckResult{"fail", fmt.Sprintf("%s missing %d guardrail rule(s) (%s)", harness, missing, syncHint)}
}

func unsetOr(value string) string {
	if value == "" {
		return "unset"
	}
	return value
}

func checkClaude(paths Paths, vibe ComposedVibe, pinned []PinnedMcp) []CheckResult {
	results := []CheckResult{checkRulesFile(paths.Claude.ClaudeMd, vibe.RulesByHarness["claude"], "claude CLAUDE.md synced", "claude CLAUDE.md")}
	results = append(results, checkJSONMcps("claude", mcpsFor(pinned, "claude"), paths.Claude.UserConfigJSON, toClaudeMcpEntry)...)

	perms := compileClaudePermissions(vibe.Guardrails.Policy())
	if !fileExists(paths.Claude.SettingsJSON) {
		return append(results, CheckResult{"fail", fmt.Sprintf("claude settings.json missing (%s)", syncHint)})
	}
	settings, err := readJSONObject(paths.Claude.SettingsJSON)
	if err != nil {
		return append(results, CheckResult{"fail", "claude settings.json is not valid JSON: " + err.Error()})
	}
	mode := ""
	if p := settings.GetMap("permissions"); p != nil {
		mode = p.GetString("defaultMode")
	}
	if mode == perms.DefaultMode {
		results = append(results, CheckResult{"pass", "claude mode is " + mode})
	} else {
		results = append(results, CheckResult{"fail", fmt.Sprintf(`claude mode is "%s" (expected "%s")`, unsetOr(mode), perms.DefaultMode)})
	}
	return append(results, checkGuardrailLists("claude", settings, perms.Ask, perms.Allow))
}

// ---- Antigravity (agy) ----

func toAgyMcpEntry(mcp PinnedMcp) (*OMap, error) {
	launcher, err := compileMcpLauncher(mcp)
	if err != nil {
		return nil, err
	}
	entry := NewOMap()
	if launcher.Kind == "http" {
		entry.Set("url", launcher.URL)
	} else {
		entry.Set("command", launcher.Command)
		entry.Set("args", stringsToAny(launcher.Args))
	}
	if launcher.Env.Len() > 0 {
		entry.Set("env", envToOMap(launcher.Env))
	}
	return entry, nil
}

// agyPersistsMode is false for auto mode: agy accepts `"agentMode": "auto"` in
// settings.json but removes it on its next start, so auto mode can only be
// requested per session (`agy --mode auto`). Writing it would make every sync
// report a change that never sticks.
func agyPersistsMode(mode string) bool { return mode != "auto" }

const agyAutoModeHint = "agy does not keep auto mode in settings.json; start it with `agy --mode auto` (or a shell alias)"

func syncAgy(paths Paths, vibe ComposedVibe, pinned []PinnedMcp, prevState *HarnessManagedState, backup *BackupTracker, dryRun bool) (HarnessSync, error) {
	opts := SyncOpts{HomeDir: paths.HomeDir, Backup: backup, DryRun: dryRun}
	prev := prevOrEmpty(prevState)

	// Rules: ~/.gemini/config/AGENTS.md
	actions, err := syncRulesFile(filepath.Join(paths.CompiledDir, "agy.AGENTS.md"), vibe.RulesByHarness["agy"], paths.Agy.AgentsMd, opts)
	if err != nil {
		return HarnessSync{}, err
	}

	// Skills: ~/.gemini/config/skills/<name>
	skillActions, managedSkills, err := syncSkillsDir(vibe.Skills, paths.Agy.SkillsDir, prev.SkillNames, opts)
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, skillActions...)

	// MCP servers: ~/.gemini/config/mcp_config.json, leaving other servers alone
	target := mcpsFor(pinned, "agy")
	servers, err := namedServers(target, toAgyMcpEntry)
	if err != nil {
		return HarnessSync{}, err
	}
	mcpOpts := opts
	mcpOpts.Mode = 0o644
	mcpActions, err := upsertJSONMcpServers(paths.Agy.McpConfig, servers, prev.McpNames, mcpOpts)
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, mcpActions...)

	// Mode and guardrails: ~/.gemini/antigravity-cli/settings.json
	perms := compileAgyPermissions(vibe.Guardrails.Policy())
	permActions, err := mergeJSONPermissions(PermissionMergeInput{
		SettingsPath: paths.Agy.CliSettings, ModeField: "agentMode",
		DesiredMode: perms.AgentMode, UpgradeFromModes: []string{"default", "accept-edits"},
		SkipMode:     !agyPersistsMode(perms.AgentMode),
		DesiredAllow: perms.Allow, DesiredAsk: perms.Ask, DesiredDeny: perms.Deny,
		PrevState: prevState, DryRun: dryRun,
	})
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, permActions...)

	return HarnessSync{Actions: actions, State: HarnessManagedState{
		McpNames: mcpNames(target), PermissionAllow: perms.Allow, PermissionAsk: perms.Ask, PermissionDeny: perms.Deny, SkillNames: managedSkills,
	}}, nil
}

func checkAgy(paths Paths, vibe ComposedVibe, pinned []PinnedMcp) []CheckResult {
	compiledRulesPath := filepath.Join(paths.CompiledDir, "agy.AGENTS.md")
	results := []CheckResult{checkRulesFile(paths.Agy.AgentsMd, vibe.RulesByHarness["agy"], fmt.Sprintf("agy rules synced (%s)", compiledRulesPath), "agy AGENTS.md")}
	results = append(results, checkJSONMcps("agy", mcpsFor(pinned, "agy"), paths.Agy.McpConfig, toAgyMcpEntry)...)

	perms := compileAgyPermissions(vibe.Guardrails.Policy())
	if !fileExists(paths.Agy.CliSettings) {
		return append(results, CheckResult{"fail", fmt.Sprintf("agy settings.json missing (%s)", syncHint)})
	}
	settings, err := readJSONObject(paths.Agy.CliSettings)
	if err != nil {
		return append(results, CheckResult{"fail", "agy settings.json is not valid JSON: " + err.Error()})
	}
	mode := settings.GetString("agentMode")
	switch {
	case !agyPersistsMode(perms.AgentMode):
		results = append(results, CheckResult{"warn", agyAutoModeHint})
	case mode == perms.AgentMode:
		results = append(results, CheckResult{"pass", "agy mode is " + mode})
	default:
		results = append(results, CheckResult{"fail", fmt.Sprintf(`agy mode is "%s" (expected "%s")`, unsetOr(mode), perms.AgentMode)})
	}
	return append(results, checkGuardrailLists("agy", settings, perms.Ask, perms.Allow))
}

// ---- Codex ----

// Codex config keys: approvals_reviewer routes approval requests to its automatic reviewer.
const (
	codexApprovalsKey   = "approvals_reviewer"
	codexAutoReview     = "auto_review"
	codexSandboxModeKey = "sandbox_mode"
	codexWorkspaceWrite = "workspace-write"
	codexSandboxTable   = "sandbox_workspace_write"
	codexNetworkKey     = "network_access"
)

func readFileOrEmpty(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(raw)
}

func syncCodex(paths Paths, vibe ComposedVibe, pinned []PinnedMcp, prevState *HarnessManagedState, backup *BackupTracker, dryRun bool) (HarnessSync, error) {
	opts := SyncOpts{HomeDir: paths.HomeDir, Backup: backup, DryRun: dryRun}
	prev := prevOrEmpty(prevState)

	// Rules: ~/.codex/AGENTS.md
	actions, err := syncRulesFile(filepath.Join(paths.CompiledDir, "codex.AGENTS.md"), vibe.RulesByHarness["codex"], paths.Codex.AgentsMd, opts)
	if err != nil {
		return HarnessSync{}, err
	}

	// Codex's older guidance location still gets bug-fixes.md, as a link to the shared copy.
	for _, g := range vibe.Guidance {
		if g.RelativePath == "bug-fixes.md" {
			linked, err := syncSymlink(filepath.Join(paths.SharedGuidanceDir, "bug-fixes.md"), filepath.Join(paths.Codex.GuidanceDir, "bug-fixes.md"), opts)
			if err != nil {
				return HarnessSync{}, err
			}
			actions = append(actions, linked...)
			break
		}
	}

	// Guardrails: a regular file at ~/.codex/rules/vibepack.rules, because Codex ignores symlinked rules.
	ruleActions, err := syncRegularFile(paths.Codex.ManagedRulesFile, compileCodexRules(vibe.Guardrails.Policy()), opts)
	if err != nil {
		return HarnessSync{}, err
	}
	actions = append(actions, ruleActions...)

	// Retire agent-setup.rules so Codex does not evaluate two copies of the rules.
	legacyRules := filepath.Join(paths.Codex.RulesDir, "agent-setup.rules")
	if pathExists(legacyRules) {
		backed, err := backupPath(legacyRules, paths.HomeDir, backup, dryRun)
		if err != nil {
			return HarnessSync{}, err
		}
		actions = append(actions, SyncAction{legacyRules, "backup", fmt.Sprintf("retire legacy %s -> %s", legacyRules, backed)})
	}

	// MCP servers: rewritten in place in ~/.codex/config.toml, leaving other servers and tool approvals alone
	target := mcpsFor(pinned, "codex")
	launchers := []NamedLauncher{}
	for _, m := range target {
		launcher, err := compileMcpLauncher(m)
		if err != nil {
			return HarnessSync{}, err
		}
		launchers = append(launchers, NamedLauncher{m.Name, launcher})
	}
	configToml := paths.Codex.ConfigToml
	existed := fileExists(configToml)
	tomlRes := upsertCodexConfigToml(readFileOrEmpty(configToml), launchers, prev.McpNames)
	content := tomlRes.Content

	// Auto mode: approvals_reviewer = "auto_review", only when unset. An existing value is the user's choice.
	autoAdded := false
	if vibe.Guardrails.Mode == "auto" {
		content, autoAdded = addTopLevelTomlString(content, codexApprovalsKey, codexAutoReview)
	}

	// Sandbox network access: only when the user's config asks for it, and only when unset.
	modeAdded, networkAdded := false, false
	if vibe.Guardrails.SandboxNetwork {
		content, modeAdded = addTopLevelTomlString(content, codexSandboxModeKey, codexWorkspaceWrite)
		content, networkAdded = addTomlTableBoolean(content, codexSandboxTable, codexNetworkKey, true)
	}

	mcpChanged := len(tomlRes.Added)+len(tomlRes.Updated)+len(tomlRes.Removed) > 0
	if (mcpChanged || autoAdded || modeAdded || networkAdded) && !dryRun {
		if err := writeFileAtomic(configToml, content, 0o600); err != nil {
			return HarnessSync{}, err
		}
	}
	action := "create"
	if existed {
		action = "update"
	}
	if modeAdded || networkAdded {
		actions = append(actions, SyncAction{configToml, action, fmt.Sprintf("let the codex sandbox reach the network in %s (sandboxNetwork)", configToml)})
	}
	if autoAdded {
		actions = append(actions, SyncAction{configToml, action, fmt.Sprintf(`set %s = "%s" in %s (mode=auto)`, codexApprovalsKey, codexAutoReview, configToml)})
	}
	if mcpChanged {
		summary := []string{}
		if len(tomlRes.Added) > 0 {
			summary = append(summary, "+"+strings.Join(tomlRes.Added, ","))
		}
		if len(tomlRes.Updated) > 0 {
			summary = append(summary, "~"+strings.Join(tomlRes.Updated, ","))
		}
		if len(tomlRes.Removed) > 0 {
			summary = append(summary, "-"+strings.Join(tomlRes.Removed, ","))
		}
		actions = append(actions, SyncAction{configToml, action, fmt.Sprintf("sync MCP servers in %s (%s)", configToml, strings.Join(summary, " "))})
	}

	return HarnessSync{Actions: actions, State: HarnessManagedState{
		McpNames: mcpNames(target), PermissionAllow: []string{}, PermissionAsk: []string{}, PermissionDeny: []string{}, SkillNames: skillNames(vibe.Skills),
	}}, nil
}

func checkCodex(paths Paths, vibe ComposedVibe, pinned []PinnedMcp) []CheckResult {
	results := []CheckResult{checkRulesFile(paths.Codex.AgentsMd, vibe.RulesByHarness["codex"], "codex AGENTS.md synced", "codex AGENTS.md")}

	rulesFile := paths.Codex.ManagedRulesFile
	switch {
	case isSymlink(rulesFile):
		results = append(results, CheckResult{"fail", "codex vibepack.rules is a symlink (Codex ignores symlinked .rules files)"})
	case !fileExists(rulesFile):
		results = append(results, CheckResult{"fail", fmt.Sprintf("codex vibepack.rules missing (%s)", syncHint)})
	case readFileOrEmpty(rulesFile) == compileCodexRules(vibe.Guardrails.Policy()):
		results = append(results, CheckResult{"pass", "codex guardrails synced (regular file)"})
	default:
		results = append(results, CheckResult{"fail", fmt.Sprintf("codex vibepack.rules differs from compiled guardrails (%s)", syncHint)})
	}

	tomlText := readFileOrEmpty(paths.Codex.ConfigToml)
	if vibe.Guardrails.Mode == "auto" {
		reviewer, isString := readTopLevelTomlString(tomlText, codexApprovalsKey)
		switch {
		case isString && reviewer == codexAutoReview:
			results = append(results, CheckResult{"pass", "codex mode is auto (approvals go to automatic review)"})
		case hasTopLevelTomlKey(tomlText, codexApprovalsKey):
			shown := "a custom value"
			if isString {
				shown = `"` + reviewer + `"`
			}
			results = append(results, CheckResult{"warn", fmt.Sprintf(`codex %s is set to %s; left as is (expected "%s" for auto mode)`, codexApprovalsKey, shown, codexAutoReview)})
		default:
			results = append(results, CheckResult{"fail", fmt.Sprintf("codex %s is unset, so every approval prompts (%s)", codexApprovalsKey, syncHint)})
		}
	}
	if vibe.Guardrails.SandboxNetwork {
		network, isBool := readTomlTableBoolean(tomlText, codexSandboxTable, codexNetworkKey)
		switch {
		case isBool && network:
			results = append(results, CheckResult{"pass", "codex sandbox can reach the network"})
		case isBool:
			results = append(results, CheckResult{"warn", fmt.Sprintf("codex %s.%s is set to false; left as is (sandboxNetwork expects true)", codexSandboxTable, codexNetworkKey)})
		default:
			results = append(results, CheckResult{"fail", fmt.Sprintf("codex sandbox network access is not set (%s)", syncHint)})
		}
	}
	for _, m := range mcpsFor(pinned, "codex") {
		expected, err := compileMcpLauncher(m)
		parsed := parseCodexMcpServer(tomlText, m.Name)
		matches := err == nil && parsed != nil
		if matches {
			if expected.Kind == "http" {
				matches = parsed.URL == expected.URL
			} else {
				matches = parsed.Command == expected.Command && strings.Join(parsed.Args, "\x00") == strings.Join(expected.Args, "\x00") && len(parsed.Args) == len(expected.Args)
			}
		}
		if matches {
			results = append(results, CheckResult{"pass", fmt.Sprintf(`codex MCP "%s" pinned%s`, m.Name, pinnedLabel(m))})
		} else {
			results = append(results, CheckResult{"fail", fmt.Sprintf(`codex MCP "%s" missing or version drifted in config.toml (%s)`, m.Name, syncHint)})
		}
	}
	return results
}

// ---- detection ----

type HarnessDetection struct {
	ID              HarnessID
	Installed       bool
	BinaryPath      string
	ConfigDirExists bool
}

// detectHarnesses reports which agent CLIs are on this machine. A nil which uses PATH.
func detectHarnesses(paths Paths, which func(cmd string) string, filter []HarnessID) []HarnessDetection {
	if which == nil {
		which = func(cmd string) string { return whichCommand(cmd, "") }
	}
	roots := map[HarnessID]string{"agy": paths.Agy.RootDir, "claude": paths.Claude.RootDir, "codex": paths.Codex.RootDir}
	out := []HarnessDetection{}
	for _, id := range AllHarnesses {
		binaryPath := which(id)
		configDirExists := fileExists(roots[id])
		allowed := len(filter) == 0 || contains(filter, id)
		out = append(out, HarnessDetection{ID: id, Installed: allowed && (binaryPath != "" || configDirExists), BinaryPath: binaryPath, ConfigDirExists: configDirExists})
	}
	return out
}
