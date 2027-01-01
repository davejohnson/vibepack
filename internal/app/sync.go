package app

import (
	"fmt"
	"strings"
)

type SyncOptions struct {
	DryRun  bool
	Refresh bool
	Offline bool
	// Profile for this sync. Unset means the profile saved in state.json.
	Profile        ProfileRequest
	ConfigOverride *UserConfig
	Fetcher        Fetcher
	Which          func(cmd string) string
}

type PackChange struct {
	ID   string
	From string
	To   string
}

type SyncReport struct {
	DryRun            bool
	ActiveProfile     string
	DetectedHarnesses []HarnessID
	Packs             []LoadedPack
	PinnedMcps        []PinnedMcp
	PackChanges       []PackChange
	McpChanges        []McpChange
	Actions           []SyncAction
	Warnings          []string
	BackupRoot        string
}

func shortCommit(commit string) string { return commit[:min(7, len(commit))] }

func noConfigError(paths Paths) error {
	return fmt.Errorf("No vibepack config found at %s. Run `vibepack init` first.", paths.ConfigFile)
}

func runSync(paths Paths, options SyncOptions) (SyncReport, error) {
	report := SyncReport{DryRun: options.DryRun, PackChanges: []PackChange{}, Actions: []SyncAction{}}

	rawConfig := options.ConfigOverride
	if rawConfig == nil {
		loaded, err := loadUserConfig(paths)
		if err != nil {
			return report, err
		}
		if loaded == nil {
			return report, noConfigError(paths)
		}
		rawConfig = loaded
	}

	prevLock, err := loadLockfile(paths)
	if err != nil {
		return report, err
	}
	prevState, err := loadState(paths)
	if err != nil {
		return report, err
	}
	activeProfile, err := resolveActiveProfile(options.Profile, prevState.ActiveProfile)
	if err != nil {
		return report, err
	}
	effective, err := resolveEffectiveConfig(rawConfig, activeProfile)
	if err != nil {
		return report, err
	}
	config := effective.Config
	report.ActiveProfile = activeProfile
	backup := createBackupTracker(paths.BackupBaseDir)

	// 1. Load packs, keeping lock entries that other profiles still use.
	referenced := collectAllReferencedPacks(rawConfig)
	nextPackLocks := Ordered[LockedPack]{m: map[string]LockedPack{}}
	for _, id := range prevLock.Packs.Keys() {
		locked, _ := prevLock.Packs.Get(id)
		if contains(referenced, id) || contains(referenced, locked.Source) {
			nextPackLocks.Set(id, locked)
		}
	}

	exclude := []string{}
	for ref := range effective.ExcludePacks {
		exclude = append(exclude, ref)
	}
	packs, err := loadPacks(config.Packs, LoadPackOptions{
		HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Lockfile: &prevLock, Refresh: options.Refresh, Exclude: exclude,
	})
	if err != nil {
		return report, err
	}
	report.Packs = packs
	for _, loaded := range packs {
		// Only packs followed directly are pinned. An included neighbour shares the including pack's
		// commit and a built-in ships with vibepack, so neither can disturb another profile's pin.
		if loaded.IncludedBy != "" {
			continue
		}
		prev, _ := prevLock.Packs.Get(loaded.ID)
		nextVersion := loaded.Manifest.Version
		if loaded.Commit != "" {
			nextVersion = shortCommit(loaded.Commit)
		}
		prevVersion := prev.Version
		if prev.Commit != "" {
			prevVersion = shortCommit(prev.Commit)
		}
		if prevVersion != nextVersion {
			report.PackChanges = append(report.PackChanges, PackChange{ID: loaded.ID, From: prevVersion, To: nextVersion})
		}
		nextPackLocks.Set(loaded.ID, LockedPack{Source: loaded.Source, Version: loaded.Manifest.Version, Commit: loaded.Commit, UpdatedAt: isoNow()})
	}

	// 2. Compose rules, skills, guidance, guardrails and MCP servers.
	vibe := composeVibe(config, packs, effective.ExcludeMcps)

	// 3. Pin exact MCP versions.
	resolution, err := resolveMcps(vibe.Mcps, prevLock, ResolveOptions{Refresh: options.Refresh, Offline: options.Offline, Fetcher: options.Fetcher})
	if err != nil {
		return report, err
	}
	report.PinnedMcps = resolution.Pinned
	report.McpChanges = resolution.Changes
	report.Warnings = resolution.Warnings

	// 4. Find the installed harnesses.
	report.DetectedHarnesses = []HarnessID{}
	for _, d := range detectHarnesses(paths, options.Which, config.Harnesses) {
		if d.Installed {
			report.DetectedHarnesses = append(report.DetectedHarnesses, d.ID)
		}
	}

	// 5. Copy shipped and downloaded skills to ~/.config/vibepack/compiled/skills, so installed links never point into a cache.
	vibe.Skills, err = materializeBundledSkills(paths, vibe.Skills, options.DryRun)
	if err != nil {
		return report, err
	}
	shared, err := syncSharedLayer(paths, vibe.Skills, vibe.Guidance, prevState.SharedSkills, prevState.SharedGuidance, backup, options.DryRun)
	if err != nil {
		return report, err
	}
	report.Actions = append(report.Actions, shared.Actions...)

	// 6. Sync each installed harness.
	nextHarnesses := prevState.Harnesses.Clone()
	if nextHarnesses.m == nil {
		nextHarnesses.m = map[string]HarnessManagedState{}
	}
	syncers := map[HarnessID]func(Paths, ComposedVibe, []PinnedMcp, *HarnessManagedState, *BackupTracker, bool) (HarnessSync, error){
		"agy": syncAgy, "claude": syncClaude, "codex": syncCodex,
	}
	for _, harness := range report.DetectedHarnesses {
		var prev *HarnessManagedState
		if state, ok := prevState.Harnesses.Get(harness); ok {
			prev = &state
		}
		res, err := syncers[harness](paths, vibe, resolution.Pinned, prev, backup, options.DryRun)
		if err != nil {
			return report, err
		}
		report.Actions = append(report.Actions, res.Actions...)
		nextHarnesses.Set(harness, res.State)
	}

	// 7. Save the lockfile and the record of what vibepack manages.
	if !options.DryRun {
		if err := saveLockfile(paths, Lockfile{SchemaVersion: 1, Packs: nextPackLocks, Mcps: resolution.UpdatedLocks}); err != nil {
			return report, err
		}
		err := saveState(paths, ManagedState{
			SchemaVersion: 1, LastSyncedAt: isoNow(), ActiveProfile: activeProfile, Harnesses: nextHarnesses,
			SharedSkills: shared.SharedSkills, SharedGuidance: shared.SharedGuidance,
		})
		if err != nil {
			return report, err
		}
	}

	if backup.Used {
		report.BackupRoot = backup.Root
	}
	return report, nil
}

func orNew(from string) string {
	if from == "" {
		return "(new)"
	}
	return from
}

func formatSyncReport(report SyncReport) string {
	lines := []string{}
	prefix := ""
	if report.DryRun {
		prefix = "[dry-run] "
	}
	if report.ActiveProfile != "" {
		lines = append(lines, prefix+"Profile: "+report.ActiveProfile)
	}
	harnesses := "(none detected)"
	if len(report.DetectedHarnesses) > 0 {
		harnesses = strings.Join(report.DetectedHarnesses, ", ")
	}
	lines = append(lines, prefix+"Harnesses: "+harnesses)
	names := []string{}
	for _, p := range report.Packs {
		if p.IncludedBy != "" {
			names = append(names, fmt.Sprintf("%s (included by %s)", p.ID, p.IncludedBy))
		} else {
			names = append(names, p.ID)
		}
	}
	lines = append(lines, fmt.Sprintf("%sPacks (%d): %s", prefix, len(report.Packs), strings.Join(names, ", ")))

	if len(report.PackChanges) > 0 {
		lines = append(lines, "", "Pack changes:")
		for _, c := range report.PackChanges {
			lines = append(lines, fmt.Sprintf("  - %s: %s -> %s", c.ID, orNew(c.From), c.To))
		}
	}
	if len(report.McpChanges) > 0 {
		lines = append(lines, "", "MCP version pins:")
		for _, c := range report.McpChanges {
			label := c.Name
			if c.PackageName != "" {
				label = fmt.Sprintf("%s (%s)", c.Name, c.PackageName)
			}
			lines = append(lines, fmt.Sprintf("  - %s: %s -> %s", label, orNew(c.From), c.To))
		}
	}
	if len(report.Actions) > 0 {
		lines = append(lines, "", fmt.Sprintf("%sChanges (%d):", prefix, len(report.Actions)))
		for _, act := range report.Actions {
			lines = append(lines, fmt.Sprintf("  [%s] %s", act.Action, act.Detail))
		}
	} else {
		lines = append(lines, "", prefix+"Everything is already up to date.")
	}
	if len(report.Warnings) > 0 {
		lines = append(lines, "", "Warnings:")
		for _, w := range report.Warnings {
			lines = append(lines, "  ! "+w)
		}
	}
	if report.BackupRoot != "" {
		lines = append(lines, "", "Backups saved to "+report.BackupRoot)
	}
	return strings.Join(lines, "\n")
}
