package app

import "testing"

var samplePolicy = GuardrailPolicy{
	Mode: "auto",
	Allow: []CommandGuardrail{
		{Cmd: []CmdToken{Word("gh"), Word("pr"), Alts("view", "list")}},
		{Cmd: Cmd("git", "status")},
	},
	Ask: []CommandGuardrail{
		{Cmd: Cmd("git", "push"), WithAnyFlag: []string{"--force", "-f"}},
		{Cmd: Cmd("git", "reset", "--hard")},
		{Cmd: Cmd("find"), WithAnyFlag: []string{"-delete", "-exec"}},
	},
	AllowMcp:       []string{"fetch/*", "hypervibe/*"},
	AskMcp:         []string{"hypervibe/hv_deploy", "hypervibe/hv_apply"},
	DenyMcp:        []string{"hypervibe/hv_destroy"},
	AllowNativeWeb: boolPtr(true),
}

func TestAgyPermissions(t *testing.T) {
	out := compileAgyPermissions(samplePolicy)
	equal(t, out.AgentMode, "auto")
	has(t, out.Allow, "mcp(fetch/*)", "mcp(hypervibe/*)", "command(gh pr view)", "command(gh pr list)", "command(git status)")
	has(t, out.Ask, "mcp(hypervibe/hv_deploy)", "mcp(hypervibe/hv_apply)", "command(git push --force)", "command(git push -f)",
		"command(regex:git push .* (--force|-f))", "command(git reset --hard)", "command(find -delete)")
	has(t, out.Deny, "mcp(hypervibe/hv_destroy)")
}

func TestClaudePermissions(t *testing.T) {
	out := compileClaudePermissions(samplePolicy)
	equal(t, out.DefaultMode, "auto")
	has(t, out.Allow, "WebSearch", "WebFetch", "mcp__fetch__*", "mcp__hypervibe__*", "Bash(gh pr view *)")
	has(t, out.Ask, "mcp__hypervibe__hv_deploy", "mcp__hypervibe__hv_apply", "Bash(git push *--force*)", "Bash(git push -f *)",
		"Bash(git push * -f *)", "Bash(git reset --hard *)")
	has(t, out.Deny, "mcp__hypervibe__hv_destroy")
}

func TestCodexRules(t *testing.T) {
	hasText(t, compileCodexRules(samplePolicy),
		`prefix_rule(pattern=["gh", "pr", ["view", "list"]], decision="allow")`,
		`prefix_rule(pattern=["git", "status"], decision="allow")`,
		`prefix_rule(pattern=["git", "push", "--force"], decision="prompt")`,
		`prefix_rule(pattern=["git", "push", "-f"], decision="prompt")`,
		`prefix_rule(pattern=["git", "reset", "--hard"], decision="prompt")`)
}
