package app

import (
	"sort"
	"strings"
)

func composeRulesForHarness(packs []LoadedPack, personalRules string, harness HarnessID) string {
	sections := []string{
		"<!-- Managed by vibepack. Edit your packs or ~/.config/vibepack/config.json and run `vibepack sync`. -->",
	}
	for _, pack := range packs {
		for _, frag := range pack.Rules {
			if len(frag.Harnesses) > 0 && !contains(frag.Harnesses, harness) {
				continue
			}
			if content := strings.TrimSpace(frag.Content); content != "" {
				sections = append(sections, content)
			}
		}
	}
	if personal := strings.TrimSpace(personalRules); personal != "" {
		sections = append(sections, personal)
	}
	return strings.Join(sections, "\n\n") + "\n"
}

// mergeMcp lays the user's settings for a server over a pack's, field by field.
func mergeMcp(base, over McpSpec) McpSpec {
	out := base
	out.Name = over.Name
	out.Transport = over.Transport
	if over.Package != "" {
		out.Package = over.Package
	}
	if over.Version != "" {
		out.Version = over.Version
	}
	if over.Command != "" {
		out.Command = over.Command
	}
	if over.Args != nil {
		out.Args = over.Args
	}
	if over.URL != "" {
		out.URL = over.URL
	}
	if over.EnvVars != nil {
		out.EnvVars = over.EnvVars
	}
	if !over.Env.IsZero() {
		out.Env = over.Env
	}
	if over.Harnesses != nil {
		out.Harnesses = over.Harnesses
	}
	if over.SkipIfNative != nil {
		out.SkipIfNative = over.SkipIfNative
	}
	if over.ForceAll != nil {
		out.ForceAll = over.ForceAll
	}
	if over.Description != "" {
		out.Description = over.Description
	}
	return out
}

func composeVibe(config *UserConfig, packs []LoadedPack, excludeMcps map[string]bool) ComposedVibe {
	rulesByHarness := map[HarnessID]string{}
	for _, harness := range AllHarnesses {
		rulesByHarness[harness] = composeRulesForHarness(packs, config.PersonalRules, harness)
	}

	// The last pack wins when two packs ship a skill or guidance file of the same name.
	var skills Ordered[SkillEntry]
	var guidance Ordered[GuidanceEntry]
	var mcps Ordered[ComposedMcp]
	var prereqs Ordered[PrerequisiteSpec]

	g := ComposedGuardrails{
		Allow: []CommandGuardrail{}, Ask: []CommandGuardrail{}, Deny: []CommandGuardrail{},
		AllowMcp: []string{}, AskMcp: []string{}, DenyMcp: []string{},
	}

	for _, pack := range packs {
		for _, skill := range pack.Skills {
			skills.Set(skill.Name, skill)
		}
		for _, guide := range pack.Guidance {
			guidance.Set(guide.RelativePath, guide)
		}
		for _, mcp := range pack.Mcps {
			if excludeMcps[mcp.Name] {
				continue
			}
			mcps.Set(mcp.Name, ComposedMcp{McpSpec: mcp, SourcePack: pack.ID})
		}
		for _, prereq := range pack.Prerequisites {
			merged := prereq
			if existing, ok := prereqs.Get(prereq.Cmd); ok {
				if merged.Purpose == "" {
					merged.Purpose = existing.Purpose
				}
				if merged.InstallHint == nil {
					merged.InstallHint = existing.InstallHint
				}
				merged.Required = boolPtr(isTrue(existing.Required) || isTrue(prereq.Required))
				merged.CheckNonLoginPath = boolPtr(isTrue(existing.CheckNonLoginPath) || isTrue(prereq.CheckNonLoginPath))
			} else {
				merged.Required = boolPtr(isTrue(prereq.Required))
				merged.CheckNonLoginPath = boolPtr(isTrue(prereq.CheckNonLoginPath))
			}
			prereqs.Set(prereq.Cmd, merged)
		}
		if pg := pack.Guardrails; pg != nil {
			g.Allow = append(g.Allow, pg.Allow...)
			g.Ask = append(g.Ask, pg.Ask...)
			g.Deny = append(g.Deny, pg.Deny...)
			g.AllowMcp = append(g.AllowMcp, pg.AllowMcp...)
			g.AskMcp = append(g.AskMcp, pg.AskMcp...)
			g.DenyMcp = append(g.DenyMcp, pg.DenyMcp...)
			if isTrue(pg.AllowNativeWeb) {
				g.AllowNativeWeb = true
			}
		}
	}

	// The user's own config wins for any MCP server it names.
	for _, userMcp := range config.Mcps {
		existing, _ := mcps.Get(userMcp.Name)
		mcps.Set(userMcp.Name, ComposedMcp{McpSpec: mergeMcp(existing.McpSpec, userMcp), SourcePack: "user"})
	}

	mode := config.Mode
	if ug := config.Guardrails; ug != nil {
		g.Allow = append(g.Allow, ug.Allow...)
		g.Ask = append(g.Ask, ug.Ask...)
		g.Deny = append(g.Deny, ug.Deny...)
		g.AllowMcp = append(g.AllowMcp, ug.AllowMcp...)
		g.AskMcp = append(g.AskMcp, ug.AskMcp...)
		g.DenyMcp = append(g.DenyMcp, ug.DenyMcp...)
		if ug.AllowNativeWeb != nil {
			g.AllowNativeWeb = *ug.AllowNativeWeb
		}
		if ug.Mode != "" {
			mode = ug.Mode
		}
		// Never taken from a pack: widening the sandbox is the user's decision alone.
		g.SandboxNetwork = isTrue(ug.SandboxNetwork)
	}
	mode = modeOrAuto(mode)
	g.Mode = mode
	g.AllowMcp, g.AskMcp, g.DenyMcp = dedupe(g.AllowMcp), dedupe(g.AskMcp), dedupe(g.DenyMcp)

	vibe := ComposedVibe{
		Mode: mode, Packs: packs, RulesByHarness: rulesByHarness, Guardrails: g,
		Skills: []SkillEntry{}, Guidance: []GuidanceEntry{}, Mcps: []ComposedMcp{}, Prerequisites: []PrerequisiteSpec{},
	}
	for _, k := range skills.Keys() {
		v, _ := skills.Get(k)
		vibe.Skills = append(vibe.Skills, v)
	}
	sort.SliceStable(vibe.Skills, func(i, j int) bool { return localeLess(vibe.Skills[i].Name, vibe.Skills[j].Name) })
	for _, k := range guidance.Keys() {
		v, _ := guidance.Get(k)
		vibe.Guidance = append(vibe.Guidance, v)
	}
	sort.SliceStable(vibe.Guidance, func(i, j int) bool {
		return localeLess(vibe.Guidance[i].RelativePath, vibe.Guidance[j].RelativePath)
	})
	for _, k := range mcps.Keys() {
		v, _ := mcps.Get(k)
		vibe.Mcps = append(vibe.Mcps, v)
	}
	for _, k := range prereqs.Keys() {
		v, _ := prereqs.Get(k)
		vibe.Prerequisites = append(vibe.Prerequisites, v)
	}
	return vibe
}
