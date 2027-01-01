package app

import (
	"fmt"
	"strings"
)

// absoluteLocalRef makes a local pack path absolute: it is stored in config
// and read again by later commands run from any folder. Paths starting with ~
// are kept as written so they stay portable across machines.
func absoluteLocalRef(rawPath string) string {
	if rawPath == "~" || strings.HasPrefix(rawPath, "~/") {
		return "local:" + rawPath
	}
	return "local:" + absPath(rawPath)
}

func normalizePackRef(ref string) string {
	if strings.HasPrefix(ref, "local:") {
		return absoluteLocalRef(strings.TrimPrefix(ref, "local:"))
	}
	if strings.HasPrefix(ref, "builtin:") || strings.HasPrefix(ref, "gh:") {
		return ref
	}
	if contains(builtinOrder, ref) {
		return "builtin:" + ref
	}
	if ref == "." || ref == ".." || strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "./") || strings.HasPrefix(ref, "../") || strings.HasPrefix(ref, "~") {
		return absoluteLocalRef(ref)
	}
	if bareOwnerRepo.MatchString(ref) {
		return "gh:" + ref
	}
	return ref
}

func without(items []string, drop ...string) []string {
	out := []string{}
	for _, item := range items {
		if !contains(drop, item) {
			out = append(out, item)
		}
	}
	return out
}

func nilIfEmpty[T any](items []T) []T {
	if len(items) == 0 {
		return nil
	}
	return items
}

type ManageOptions struct {
	DryRun  bool
	NoSync  bool
	Offline bool
	Profile string
	Fetcher Fetcher
	Which   func(cmd string) string
}

func loadConfigOrDefault(paths Paths) (*UserConfig, error) {
	config, err := loadUserConfig(paths)
	if err != nil {
		return nil, err
	}
	if config == nil {
		fresh := createDefaultConfig(nil)
		config = &fresh
	}
	return config, nil
}

func loadConfigRequired(paths Paths, hint string) (*UserConfig, error) {
	config, err := loadUserConfig(paths)
	if err != nil {
		return nil, err
	}
	if config == nil {
		return nil, fmt.Errorf("No vibepack config found at %s.%s", paths.ConfigFile, hint)
	}
	return config, nil
}

func targetProfileName(options ManageOptions) (string, error) {
	if options.Profile == "" {
		return "", nil
	}
	return assertValidProfileName(options.Profile)
}

func defaultIfEmpty(profile string) string {
	if profile == "" {
		return "default"
	}
	return profile
}

// syncOrExplain finishes a config change: it syncs this machine when the
// change applies to it, and otherwise says that nothing local was touched.
func syncOrExplain(paths Paths, lines []string, config *UserConfig, state ManagedState, targetProfile string, options ManageOptions, otherwise func() ([]string, error)) (string, error) {
	if options.NoSync {
		return strings.Join(lines, "\n"), nil
	}
	if targetProfile == "" || targetProfile == state.ActiveProfile {
		syncOptions := SyncOptions{DryRun: options.DryRun, Offline: options.Offline, Fetcher: options.Fetcher, Which: options.Which}
		if options.DryRun {
			syncOptions.ConfigOverride = config
		}
		report, err := runSync(paths, syncOptions)
		if err != nil {
			return "", err
		}
		return strings.Join(append(lines, "", formatSyncReport(report)), "\n"), nil
	}
	if otherwise != nil {
		extra, err := otherwise()
		if err != nil {
			return "", err
		}
		lines = append(lines, extra...)
	}
	lines = append(lines, fmt.Sprintf("Active profile is \"%s\" — local harnesses were not modified. Run `vibepack push` to sync profile \"%s\".", defaultIfEmpty(state.ActiveProfile), targetProfile))
	return strings.Join(lines, "\n"), nil
}

func runAddPack(paths Paths, rawRef string, options ManageOptions) (string, error) {
	ref := normalizePackRef(rawRef)
	config, err := loadConfigOrDefault(paths)
	if err != nil {
		return "", err
	}
	if config.Packs == nil {
		config.Packs = []string{}
	}
	lock, err := loadLockfile(paths)
	if err != nil {
		return "", err
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	targetProfile, err := targetProfileName(options)
	if err != nil {
		return "", err
	}

	// Check that the pack loads alongside what is already followed, the way sync will load it: a pack
	// followed directly takes the place of the copy a bundle would bring. Without --profile the pack
	// joins the shared list, and this machine will load it under its active profile.
	checkedProfile := firstNonEmpty(targetProfile, state.ActiveProfile)
	targetEntry, _ := config.Profiles.Get(checkedProfile)
	excluded := without(targetEntry.ExcludePacks, ref)
	alreadyFollowed := append(without(config.Packs, excluded...), targetEntry.Packs...)
	loadOptions := LoadPackOptions{HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Lockfile: &lock}
	loaded, err := loadPack(ref, loadOptions)
	if err != nil {
		return "", err
	}
	loadOptions.Exclude = excluded
	if _, err := loadPacks(append(without(alreadyFollowed, loaded.ID), loaded.ID), loadOptions); err != nil {
		return "", err
	}

	changed := false
	if targetProfile != "" {
		profile, _ := config.Profiles.Get(targetProfile)
		profile.ExcludePacks = nilIfEmpty(without(profile.ExcludePacks, loaded.ID))
		if !contains(profile.Packs, loaded.ID) {
			profile.Packs = append(append([]string{}, profile.Packs...), loaded.ID)
		}
		config.Profiles.Set(targetProfile, profile)
		changed = true
	} else if !contains(config.Packs, loaded.ID) {
		config.Packs = append(config.Packs, loaded.ID)
		changed = true
	}
	if changed && !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}

	scope := ""
	if targetProfile != "" {
		scope = fmt.Sprintf(` to profile "%s"`, targetProfile)
	}
	lines := []string{fmt.Sprintf("Added pack: %s (%s)%s", loaded.ID, loaded.Manifest.Version, scope)}
	return syncOrExplain(paths, lines, config, state, targetProfile, options, nil)
}

func runRemovePack(paths Paths, rawRef string, options ManageOptions) (string, error) {
	config, err := loadConfigRequired(paths, "")
	if err != nil {
		return "", err
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	ref := normalizePackRef(rawRef)
	targetProfile, err := targetProfileName(options)
	if err != nil {
		return "", err
	}
	label := "Removed pack: " + ref

	if targetProfile != "" {
		profile, ok := config.Profiles.Get(targetProfile)
		if !ok {
			return "", fmt.Errorf(`Profile "%s" is not defined in config.json.`, targetProfile)
		}
		filtered := without(profile.Packs, ref, rawRef)
		switch {
		case len(filtered) != len(profile.Packs):
			profile.Packs = nilIfEmpty(filtered)
			label = fmt.Sprintf(`Removed pack %s from profile "%s"`, ref, targetProfile)
		case contains(config.Packs, ref) || contains(config.Packs, rawRef):
			targetRef := rawRef
			if contains(config.Packs, ref) {
				targetRef = ref
			}
			profile.ExcludePacks = dedupe(append(append([]string{}, profile.ExcludePacks...), targetRef))
			label = fmt.Sprintf(`Excluded shared pack %s in profile "%s"`, targetRef, targetProfile)
		default:
			return "", fmt.Errorf(`Pack "%s" is not active in profile "%s".`, rawRef, targetProfile)
		}
		config.Profiles.Set(targetProfile, profile)
	} else {
		filtered := without(config.Packs, ref, rawRef)
		if len(filtered) == len(config.Packs) {
			return "", fmt.Errorf(`Pack "%s" is not in your config.`, rawRef)
		}
		config.Packs = filtered
	}

	if !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}
	return syncOrExplain(paths, []string{label}, config, state, targetProfile, options, nil)
}

func withoutMcp(mcps []McpSpec, name string) []McpSpec {
	out := []McpSpec{}
	for _, m := range mcps {
		if m.Name != name {
			out = append(out, m)
		}
	}
	return out
}

func runAddMcp(paths Paths, spec McpSpec, options ManageOptions) (string, error) {
	config, err := loadConfigOrDefault(paths)
	if err != nil {
		return "", err
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	targetProfile, err := targetProfileName(options)
	if err != nil {
		return "", err
	}

	if targetProfile != "" {
		profile, _ := config.Profiles.Get(targetProfile)
		profile.ExcludeMcps = nilIfEmpty(without(profile.ExcludeMcps, spec.Name))
		profile.Mcps = append(withoutMcp(profile.Mcps, spec.Name), spec)
		config.Profiles.Set(targetProfile, profile)
	} else {
		config.Mcps = append(withoutMcp(config.Mcps, spec.Name), spec)
	}
	if !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}

	what := spec.Transport
	if spec.Package != "" {
		what += ": " + spec.Package
	}
	scope := ""
	if targetProfile != "" {
		scope = fmt.Sprintf(` in profile "%s"`, targetProfile)
	}
	lines := []string{fmt.Sprintf(`Configured MCP "%s" (%s)%s`, spec.Name, what, scope)}

	// For another machine's profile, pin an npm/pypi server in vibepack.lock.json now, so a push carries an exact version.
	pinForOtherProfile := func() ([]string, error) {
		if spec.Transport != "npm" && spec.Transport != "pypi" {
			return nil, nil
		}
		prevLock, err := loadLockfile(paths)
		if err != nil {
			return nil, err
		}
		res, err := resolveMcps([]ComposedMcp{{McpSpec: spec}}, prevLock, ResolveOptions{Offline: options.Offline, Fetcher: options.Fetcher})
		if err != nil {
			return nil, err
		}
		if !options.DryRun {
			prevLock.Mcps = res.UpdatedLocks
			if err := saveLockfile(paths, prevLock); err != nil {
				return nil, err
			}
		}
		extra := []string{}
		if len(res.Pinned) > 0 && res.Pinned[0].ResolvedVersion != "" {
			verb := "Pinned"
			if options.DryRun {
				verb = "[dry-run] Would pin"
			}
			extra = append(extra, fmt.Sprintf("%s %s @ %s in vibepack.lock.json.", verb, spec.Package, res.Pinned[0].ResolvedVersion))
		}
		for _, w := range res.Warnings {
			extra = append(extra, "! "+w)
		}
		return extra, nil
	}
	return syncOrExplain(paths, lines, config, state, targetProfile, options, pinForOtherProfile)
}

func runRemoveMcp(paths Paths, name string, options ManageOptions) (string, error) {
	config, err := loadConfigRequired(paths, "")
	if err != nil {
		return "", err
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	targetProfile, err := targetProfileName(options)
	if err != nil {
		return "", err
	}
	label := fmt.Sprintf(`Removed MCP "%s"`, name)

	if targetProfile != "" {
		profile, ok := config.Profiles.Get(targetProfile)
		if !ok {
			return "", fmt.Errorf(`Profile "%s" is not defined in config.json.`, targetProfile)
		}
		next := withoutMcp(profile.Mcps, name)
		if len(next) != len(profile.Mcps) {
			profile.Mcps = nilIfEmpty(next)
			label = fmt.Sprintf(`Removed MCP "%s" from profile "%s"`, name, targetProfile)
		} else {
			profile.ExcludeMcps = dedupe(append(append([]string{}, profile.ExcludeMcps...), name))
			label = fmt.Sprintf(`Excluded MCP "%s" in profile "%s"`, name, targetProfile)
		}
		config.Profiles.Set(targetProfile, profile)
	} else {
		next := withoutMcp(config.Mcps, name)
		if len(next) == len(config.Mcps) {
			return "", fmt.Errorf(`MCP "%s" is not in your user config. (If provided by a pack, remove the pack or exclude it in a profile.)`, name)
		}
		config.Mcps = next
	}

	if !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}
	return syncOrExplain(paths, []string{label}, config, state, targetProfile, options, nil)
}

func noConfigYet(paths Paths) string {
	return fmt.Sprintf("No config yet at %s. Run `vibepack init` to get started.", paths.ConfigFile)
}

func runProfileList(paths Paths) (string, error) {
	config, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	if config == nil {
		return noConfigYet(paths), nil
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	names := listProfileNames(config)

	lines := []string{"Active profile on this machine: " + firstNonEmpty(state.ActiveProfile, "default (shared base)"), ""}
	if len(names) == 0 {
		lines = append(lines, "Configured profiles: (none)", "Create one with `vibepack profile create <name>`.")
		return strings.Join(lines, "\n"), nil
	}
	lines = append(lines, fmt.Sprintf("Configured profiles (%d):", len(names)))
	for _, name := range names {
		p, _ := config.Profiles.Get(name)
		marker, activeTag := " ", ""
		if state.ActiveProfile == name {
			marker, activeTag = "*", " (active)"
		}
		parts := []string{}
		if len(p.Packs) > 0 {
			parts = append(parts, fmt.Sprintf("+%d pack(s)", len(p.Packs)))
		}
		if len(p.ExcludePacks) > 0 {
			parts = append(parts, fmt.Sprintf("-%d pack(s)", len(p.ExcludePacks)))
		}
		if len(p.Mcps) > 0 {
			parts = append(parts, fmt.Sprintf("%d MCP(s)", len(p.Mcps)))
		}
		if len(p.ExcludeMcps) > 0 {
			parts = append(parts, fmt.Sprintf("-%d MCP(s)", len(p.ExcludeMcps)))
		}
		if p.PersonalRules != "" {
			if isTrue(p.ReplacePersonalRules) {
				parts = append(parts, "replaces personalRules")
			} else {
				parts = append(parts, "+personalRules")
			}
		}
		if p.Mode != "" {
			parts = append(parts, "mode="+p.Mode)
		}
		summary, desc := "", ""
		if len(parts) > 0 {
			summary = fmt.Sprintf(" [%s]", strings.Join(parts, ", "))
		}
		if p.Description != "" {
			desc = " — " + p.Description
		}
		lines = append(lines, fmt.Sprintf("  %s %s%s%s%s", marker, name, activeTag, summary, desc))
	}
	return strings.Join(lines, "\n"), nil
}

type ProfileCreateOptions struct {
	ManageOptions
	Description string
	Use         bool
}

func setActiveProfile(paths Paths, profile string) error {
	state, err := loadState(paths)
	if err != nil {
		return err
	}
	state.ActiveProfile = profile
	return saveState(paths, state)
}

func runProfileCreate(paths Paths, rawName string, options ProfileCreateOptions) (string, error) {
	name, err := assertValidProfileName(rawName)
	if err != nil {
		return "", err
	}
	config, err := loadConfigOrDefault(paths)
	if err != nil {
		return "", err
	}
	if _, exists := config.Profiles.Get(name); exists {
		return "", fmt.Errorf(`Profile "%s" already exists in config.json.`, name)
	}
	config.Profiles.Set(name, ProfileOverride{Description: options.Description})
	if !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}

	first := fmt.Sprintf(`Created profile "%s"`, name)
	if options.DryRun {
		first = fmt.Sprintf(`[dry-run] Would create profile "%s"`, name)
	}
	lines := []string{first}
	if !options.Use {
		return first, nil
	}
	if !options.DryRun {
		if err := setActiveProfile(paths, name); err != nil {
			return "", err
		}
	}
	lines = append(lines, fmt.Sprintf(`Active profile set to "%s"`, name))
	if !options.NoSync {
		syncOptions := SyncOptions{DryRun: options.DryRun, Offline: options.Offline, Profile: ProfileRequest{Set: true, Name: name}, Fetcher: options.Fetcher, Which: options.Which}
		if options.DryRun {
			syncOptions.ConfigOverride = config
		}
		report, err := runSync(paths, syncOptions)
		if err != nil {
			return "", err
		}
		lines = append(lines, "", formatSyncReport(report))
	}
	return strings.Join(lines, "\n"), nil
}

// runProfileUse switches this machine's profile. "default" or "" means the shared base.
func runProfileUse(paths Paths, rawName string, options ManageOptions) (string, error) {
	config, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	if config == nil {
		return "", noConfigError(paths)
	}
	targetProfile, err := resolveActiveProfile(ProfileRequest{Set: true, Name: rawName}, "")
	if err != nil {
		return "", err
	}
	// Check the profile exists before changing anything.
	if _, err := resolveEffectiveConfig(config, targetProfile); err != nil {
		return "", err
	}
	if !options.DryRun {
		if err := setActiveProfile(paths, targetProfile); err != nil {
			return "", err
		}
	}

	label := "default (shared base)"
	if targetProfile != "" {
		label = `"` + targetProfile + `"`
	}
	lines := []string{"Active profile set to " + label}
	if options.DryRun {
		lines = []string{"[dry-run] Would switch active profile to " + label}
	}
	if !options.NoSync {
		report, err := runSync(paths, SyncOptions{DryRun: options.DryRun, Offline: options.Offline, Profile: ProfileRequest{Set: true, None: targetProfile == "", Name: targetProfile}, Fetcher: options.Fetcher, Which: options.Which})
		if err != nil {
			return "", err
		}
		lines = append(lines, "", formatSyncReport(report))
	}
	return strings.Join(lines, "\n"), nil
}

func runProfileRemove(paths Paths, rawName string, options ManageOptions) (string, error) {
	name, err := assertValidProfileName(rawName)
	if err != nil {
		return "", err
	}
	config, err := loadConfigRequired(paths, "")
	if err != nil {
		return "", err
	}
	if _, exists := config.Profiles.Get(name); !exists {
		return "", fmt.Errorf(`Profile "%s" is not defined in config.json.`, name)
	}
	config.Profiles.Delete(name)
	if config.Profiles.Len() == 0 {
		config.Profiles = Ordered[ProfileOverride]{}
	}

	state, err := loadState(paths)
	if err != nil {
		return "", err
	}
	wasActive := state.ActiveProfile == name
	if !options.DryRun {
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
		if wasActive {
			if err := setActiveProfile(paths, ""); err != nil {
				return "", err
			}
		}
	}

	lines := []string{fmt.Sprintf(`Removed profile "%s"`, name)}
	if wasActive {
		lines = append(lines, "Active profile cleared (reverted to default shared base).")
		if !options.NoSync {
			syncOptions := SyncOptions{DryRun: options.DryRun, Offline: options.Offline, Profile: ProfileRequest{Set: true, None: true}, Fetcher: options.Fetcher, Which: options.Which}
			if options.DryRun {
				syncOptions.ConfigOverride = config
			}
			report, err := runSync(paths, syncOptions)
			if err != nil {
				return "", err
			}
			lines = append(lines, "", formatSyncReport(report))
		}
	}
	return strings.Join(lines, "\n"), nil
}

func runList(paths Paths, profile ProfileRequest) (string, error) {
	rawConfig, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	lock, err := loadLockfile(paths)
	if err != nil {
		return "", err
	}
	state, err := loadState(paths)
	if err != nil {
		return "", err
	}

	lines := []string{"Detected harnesses:"}
	for _, d := range detectHarnesses(paths, nil, nil) {
		status := "not found"
		if d.Installed {
			status = "installed"
		}
		where := ""
		if d.BinaryPath != "" {
			where = fmt.Sprintf(" (%s)", d.BinaryPath)
		}
		lines = append(lines, fmt.Sprintf("  - %s: %s%s", d.ID, status, where))
	}

	if rawConfig == nil {
		lines = append(lines, "", noConfigYet(paths), "", "Built-in starter packs:")
		for _, b := range listBuiltinPacks() {
			lines = append(lines, fmt.Sprintf("  - builtin:%s: %s", b.Name, b.Description))
		}
		return strings.Join(lines, "\n"), nil
	}

	activeProfile, err := resolveActiveProfile(profile, state.ActiveProfile)
	if err != nil {
		return "", err
	}
	effective, err := resolveEffectiveConfig(rawConfig, activeProfile)
	if err != nil {
		return "", err
	}
	exclude := []string{}
	for ref := range effective.ExcludePacks {
		exclude = append(exclude, ref)
	}
	packs, err := loadPacks(effective.Config.Packs, LoadPackOptions{HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Lockfile: &lock, Exclude: exclude})
	if err != nil {
		return "", err
	}
	vibe := composeVibe(effective.Config, packs, effective.ExcludeMcps)

	lines = append(lines, "")
	profileNames := listProfileNames(rawConfig)
	if activeProfile != "" || len(profileNames) > 0 {
		lines = append(lines, "Profile: "+firstNonEmpty(activeProfile, "default (shared base)"))
		if len(profileNames) > 0 {
			lines = append(lines, "Available profiles: "+strings.Join(profileNames, ", "))
		}
	}
	lines = append(lines, "Mode: "+vibe.Mode, fmt.Sprintf("Active packs (%d):", len(packs)))
	for _, p := range packs {
		// An included pack comes with the pack that includes it, not from its own pin.
		commit := p.Commit
		if p.IncludedBy == "" {
			locked, _ := lock.Packs.Get(p.ID)
			commit = locked.Commit
		}
		version := p.Manifest.Version
		if commit != "" {
			version = shortCommit(commit)
		}
		desc := ""
		if p.Manifest.Description != "" {
			desc = " — " + p.Manifest.Description
		}
		lines = append(lines, fmt.Sprintf("  - %s @ %s%s", p.ID, version, desc))
	}

	lines = append(lines, "", fmt.Sprintf("Managed MCP servers (%d):", len(vibe.Mcps)))
	if len(vibe.Mcps) == 0 {
		lines = append(lines, "  (none)")
	}
	for _, m := range vibe.Mcps {
		locked, _ := lock.Mcps.Get(m.Name)
		version := firstNonEmpty(locked.Version, m.Version, "unpinned")
		targets := []string{}
		for _, h := range AllHarnesses {
			if shouldInstallMcpForHarness(m.McpSpec, h) {
				targets = append(targets, h)
			}
		}
		lines = append(lines, fmt.Sprintf("  - %s (%s: %s @ %s) -> [%s]", m.Name, m.Transport, firstNonEmpty(m.Package, m.URL, m.Command), version, strings.Join(targets, ", ")))
	}

	if rawConfig.Remote != nil && rawConfig.Remote.Repo != "" {
		lines = append(lines, "", "Remote sync repo: "+rawConfig.Remote.Repo)
	}
	return strings.Join(lines, "\n"), nil
}
