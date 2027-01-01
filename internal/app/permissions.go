package app

import (
	"regexp"
	"strings"
)

type AgyPermissions struct {
	AgentMode AgentMode
	Allow     []string
	Ask       []string
	Deny      []string
}

type ClaudePermissions struct {
	DefaultMode string
	Allow       []string
	Ask         []string
	Deny        []string
}

func expandCmdPrefixes(tokens []CmdToken) [][]string {
	results := [][]string{{}}
	for _, token := range tokens {
		if token.Many {
			next := [][]string{}
			for _, prefix := range results {
				for _, variant := range token.Alts {
					next = append(next, append(append([]string{}, prefix...), variant))
				}
			}
			results = next
		} else {
			for i := range results {
				results[i] = append(results[i], token.Word)
			}
		}
	}
	return results
}

func escapeRegex(s string) string { return jsRegexMeta.ReplaceAllString(s, `\$0`) }

// The characters JavaScript code conventionally escapes; kept identical so compiled rules do not change.
var jsRegexMeta = regexp.MustCompile(`[.*+?^${}()|[\]\\]`)

func compileAgyGuardrail(rule CommandGuardrail) []string {
	out := []string{}
	for _, prefix := range expandCmdPrefixes(rule.Cmd) {
		joined := strings.Join(prefix, " ")
		if len(rule.WithAnyFlag) > 0 {
			escaped := []string{}
			for _, flag := range rule.WithAnyFlag {
				out = append(out, "command("+joined+" "+flag+")")
				escaped = append(escaped, escapeRegex(flag))
			}
			flagAlt := strings.Join(escaped, "|")
			// Antigravity evaluates per-token regexes, so cover one and two intervening args.
			out = append(out, "command(regex:"+escapeRegex(joined)+" .* ("+flagAlt+"))")
			out = append(out, "command(regex:"+escapeRegex(joined)+" .* .* ("+flagAlt+"))")
		} else {
			out = append(out, "command("+joined+")")
			if isTrue(rule.AllowColonSuffix) {
				out = append(out, "command(regex:"+escapeRegex(joined)+":[a-zA-Z0-9_-]+)")
			}
		}
	}
	return out
}

func compileClaudeGuardrail(rule CommandGuardrail) []string {
	out := []string{}
	for _, prefix := range expandCmdPrefixes(rule.Cmd) {
		joined := strings.Join(prefix, " ")
		if len(rule.WithAnyFlag) > 0 {
			for _, flag := range rule.WithAnyFlag {
				if strings.HasPrefix(flag, "--") {
					out = append(out, "Bash("+joined+" *"+flag+"*)")
				} else {
					out = append(out, "Bash("+joined+" "+flag+" *)")
					out = append(out, "Bash("+joined+" * "+flag+" *)")
				}
			}
		} else {
			out = append(out, "Bash("+joined+" *)")
			if isTrue(rule.AllowColonSuffix) {
				out = append(out, "Bash("+joined+":*)")
			}
		}
	}
	return out
}

func toStarlarkToken(token CmdToken) string {
	if token.Many {
		return "[" + quoteAll(token.Alts) + "]"
	}
	return jsQuote(token.Word)
}

func compileCodexGuardrail(rule CommandGuardrail, decision string) []string {
	out := []string{}
	if len(rule.WithAnyFlag) > 0 {
		for _, prefix := range expandCmdPrefixes(rule.Cmd) {
			for _, flag := range rule.WithAnyFlag {
				pattern := quoteAll(append(append([]string{}, prefix...), flag))
				out = append(out, "prefix_rule(pattern=["+pattern+"], decision="+jsQuote(decision)+")")
			}
		}
		return out
	}
	tokens := make([]string, len(rule.Cmd))
	for i, token := range rule.Cmd {
		tokens[i] = toStarlarkToken(token)
	}
	return append(out, "prefix_rule(pattern=["+strings.Join(tokens, ", ")+"], decision="+jsQuote(decision)+")")
}

func toClaudeMcpPattern(pattern string) string {
	server, tool, found := strings.Cut(pattern, "/")
	if !found {
		return "mcp__" + pattern + "__*"
	}
	return "mcp__" + server + "__" + tool
}

func compileList(mcps []string, rules []CommandGuardrail, mcpPattern func(string) string, compile func(CommandGuardrail) []string, lead ...string) []string {
	out := append([]string{}, lead...)
	for _, mcp := range mcps {
		out = append(out, mcpPattern(mcp))
	}
	for _, rule := range rules {
		out = append(out, compile(rule)...)
	}
	return dedupe(out)
}

func modeOrAuto(mode AgentMode) AgentMode {
	if mode == "" {
		return "auto"
	}
	return mode
}

func compileAgyPermissions(policy GuardrailPolicy) AgyPermissions {
	wrap := func(mcp string) string { return "mcp(" + mcp + ")" }
	return AgyPermissions{
		AgentMode: modeOrAuto(policy.Mode),
		Allow:     compileList(policy.AllowMcp, policy.Allow, wrap, compileAgyGuardrail),
		Ask:       compileList(policy.AskMcp, policy.Ask, wrap, compileAgyGuardrail),
		Deny:      compileList(policy.DenyMcp, policy.Deny, wrap, compileAgyGuardrail),
	}
}

func compileClaudePermissions(policy GuardrailPolicy) ClaudePermissions {
	lead := []string{}
	if isTrue(policy.AllowNativeWeb) {
		lead = []string{"WebSearch", "WebFetch"}
	}
	mode := modeOrAuto(policy.Mode)
	if mode == "accept-edits" {
		mode = "acceptEdits"
	}
	return ClaudePermissions{
		DefaultMode: mode,
		Allow:       compileList(policy.AllowMcp, policy.Allow, toClaudeMcpPattern, compileClaudeGuardrail, lead...),
		Ask:         compileList(policy.AskMcp, policy.Ask, toClaudeMcpPattern, compileClaudeGuardrail),
		Deny:        compileList(policy.DenyMcp, policy.Deny, toClaudeMcpPattern, compileClaudeGuardrail),
	}
}

func compileCodexRules(policy GuardrailPolicy) string {
	lines := []string{
		"# Managed by vibepack. Do not edit manually; run `vibepack sync`.",
		"# Written as a regular file because Codex ignores symlinked .rules files.",
		"# Preserves ~/.codex/rules/default.rules for machine-local approvals.",
		"",
	}
	section := func(title string, rules []CommandGuardrail, decision string) {
		compiled := []string{}
		for _, rule := range rules {
			compiled = append(compiled, compileCodexGuardrail(rule, decision)...)
		}
		compiled = dedupe(compiled)
		if len(compiled) > 0 {
			lines = append(lines, title)
			lines = append(lines, compiled...)
			lines = append(lines, "")
		}
	}
	section("# Trusted exceptions", policy.Allow, "allow")
	section("# Safety prompts (strictest decision wins)", policy.Ask, "prompt")
	section("# Hard blocks", policy.Deny, "forbidden")
	return strings.TrimRight(strings.Join(lines, "\n"), " \t\n") + "\n"
}
