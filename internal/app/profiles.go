package app

import (
	"fmt"
	"regexp"
	"strings"
)

var profileNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func isValidProfileName(name string) bool {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || strings.ToLower(trimmed) == "default" {
		return false
	}
	return profileNamePattern.MatchString(trimmed)
}

func assertValidProfileName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", fmt.Errorf("Profile name cannot be empty.")
	}
	if strings.ToLower(trimmed) == "default" {
		return "", fmt.Errorf(`"default" is reserved for the shared base config without a profile.`)
	}
	if !profileNamePattern.MatchString(trimmed) {
		return "", fmt.Errorf(`Invalid profile name "%s". Use 1-64 letters, numbers, dots, underscores, or hyphens (starting with a letter or number).`, name)
	}
	return trimmed, nil
}

func listProfileNames(config *UserConfig) []string {
	names := config.Profiles.Keys()
	sortLocale(names)
	return names
}

// ProfileRequest is what the caller asked for: nothing (use the saved
// profile), explicitly no profile, or a named one.
type ProfileRequest struct {
	Set  bool
	None bool
	Name string
}

func resolveActiveProfile(req ProfileRequest, stateProfile string) (string, error) {
	if !req.Set {
		return stateProfile, nil
	}
	if req.None {
		return "", nil
	}
	trimmed := strings.TrimSpace(req.Name)
	if trimmed == "" || strings.ToLower(trimmed) == "default" {
		return "", nil
	}
	return assertValidProfileName(trimmed)
}

func mergeGuardrails(base, override *GuardrailPolicy) *GuardrailPolicy {
	if base == nil {
		return override
	}
	if override == nil {
		return base
	}
	merged := &GuardrailPolicy{
		Mode:           base.Mode,
		Allow:          append(append([]CommandGuardrail{}, base.Allow...), override.Allow...),
		Ask:            append(append([]CommandGuardrail{}, base.Ask...), override.Ask...),
		Deny:           append(append([]CommandGuardrail{}, base.Deny...), override.Deny...),
		AllowMcp:       dedupe(append(append([]string{}, base.AllowMcp...), override.AllowMcp...)),
		AskMcp:         dedupe(append(append([]string{}, base.AskMcp...), override.AskMcp...)),
		DenyMcp:        dedupe(append(append([]string{}, base.DenyMcp...), override.DenyMcp...)),
		AllowNativeWeb: base.AllowNativeWeb,
		SandboxNetwork: base.SandboxNetwork,
	}
	if override.Mode != "" {
		merged.Mode = override.Mode
	}
	if override.AllowNativeWeb != nil {
		merged.AllowNativeWeb = override.AllowNativeWeb
	}
	if override.SandboxNetwork != nil {
		merged.SandboxNetwork = override.SandboxNetwork
	}
	return merged
}

func mergePersonalRules(base string, profile ProfileOverride) string {
	if isTrue(profile.ReplacePersonalRules) {
		return strings.TrimSpace(profile.PersonalRules)
	}
	parts := []string{}
	for _, p := range []string{strings.TrimSpace(base), strings.TrimSpace(profile.PersonalRules)} {
		if p != "" {
			parts = append(parts, p)
		}
	}
	return strings.Join(parts, "\n\n")
}

type EffectiveConfig struct {
	Config      *UserConfig
	ProfileName string
	ExcludeMcps map[string]bool
	// Packs the active profile leaves out, even when another pack includes them
	ExcludePacks map[string]bool
}

func resolveEffectiveConfig(config *UserConfig, profileName string) (EffectiveConfig, error) {
	if profileName == "" {
		return EffectiveConfig{Config: config, ExcludeMcps: map[string]bool{}, ExcludePacks: map[string]bool{}}, nil
	}
	profile, ok := config.Profiles.Get(profileName)
	if !ok {
		available := listProfileNames(config)
		hint := "No profiles are defined in config.json yet."
		if len(available) > 0 {
			hint = fmt.Sprintf("Available profiles: %s.", strings.Join(available, ", "))
		}
		return EffectiveConfig{}, fmt.Errorf("Profile \"%s\" is not defined in config.json. %s Run `vibepack profile use <name>` or `vibepack profile use default`.", profileName, hint)
	}

	excludePacks := map[string]bool{}
	for _, p := range profile.ExcludePacks {
		excludePacks[p] = true
	}
	packs := []string{}
	seen := map[string]bool{}
	for _, pack := range config.Packs {
		if excludePacks[pack] || seen[pack] {
			continue
		}
		seen[pack] = true
		packs = append(packs, pack)
	}
	for _, pack := range profile.Packs {
		if seen[pack] {
			continue
		}
		seen[pack] = true
		packs = append(packs, pack)
	}

	excludeMcps := map[string]bool{}
	for _, name := range profile.ExcludeMcps {
		excludeMcps[name] = true
	}
	var mcps Ordered[McpSpec]
	for _, mcp := range config.Mcps {
		if excludeMcps[mcp.Name] {
			continue
		}
		mcps.Set(mcp.Name, mcp)
	}
	for _, mcp := range profile.Mcps {
		// An explicit profile MCP overrides the base and cancels an exclusion of the same name.
		delete(excludeMcps, mcp.Name)
		mcps.Set(mcp.Name, mcp)
	}
	merged := []McpSpec{}
	for _, name := range mcps.Keys() {
		spec, _ := mcps.Get(name)
		merged = append(merged, spec)
	}

	effective := *config
	if profile.Mode != "" {
		effective.Mode = profile.Mode
	}
	effective.Packs = packs
	effective.Mcps = merged
	effective.Guardrails = mergeGuardrails(config.Guardrails, profile.Guardrails)
	effective.PersonalRules = mergePersonalRules(config.PersonalRules, profile)
	if profile.Harnesses != nil {
		effective.Harnesses = profile.Harnesses
	}
	return EffectiveConfig{Config: &effective, ProfileName: profileName, ExcludeMcps: excludeMcps, ExcludePacks: excludePacks}, nil
}

// collectAllReferencedPacks lists every pack named by the base config or any profile, in first-seen order.
func collectAllReferencedPacks(config *UserConfig) []string {
	refs := append([]string{}, config.Packs...)
	for _, name := range config.Profiles.Keys() {
		profile, _ := config.Profiles.Get(name)
		refs = append(refs, profile.Packs...)
	}
	return dedupe(refs)
}

func collectAllReferencedMcpSpecs(config *UserConfig) []McpSpec {
	specs := append([]McpSpec{}, config.Mcps...)
	for _, name := range config.Profiles.Keys() {
		profile, _ := config.Profiles.Get(name)
		specs = append(specs, profile.Mcps...)
	}
	return specs
}
