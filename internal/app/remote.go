package app

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

type InitOptions struct {
	Packs      []string
	RemoteRepo string
	Profile    string
	Force      bool
	NoSync     bool
	DryRun     bool
	Offline    bool
}

func runInit(paths Paths, options InitOptions) (string, error) {
	existing, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	if existing != nil && !options.Force {
		return fmt.Sprintf("Config already exists at %s. Pass --force to overwrite, or run `vibepack sync`.", paths.ConfigFile), nil
	}

	profile := ""
	if options.Profile != "" {
		if profile, err = assertValidProfileName(options.Profile); err != nil {
			return "", err
		}
	}
	installed := []string{}
	for _, d := range detectHarnesses(paths, nil, nil) {
		if d.Installed {
			installed = append(installed, d.ID)
		}
	}

	packs := []string{}
	for _, ref := range options.Packs {
		packs = append(packs, normalizePackRef(ref))
	}
	config := createDefaultConfig(packs)
	if options.RemoteRepo != "" {
		config.Remote = &RemoteConfig{Repo: options.RemoteRepo}
	}
	if profile != "" {
		config.Profiles.Set(profile, ProfileOverride{})
	}

	if !options.DryRun {
		if err := saveUserConfig(paths, &config); err != nil {
			return "", err
		}
		if profile != "" {
			state, err := loadState(paths)
			if err != nil {
				return "", err
			}
			state.ActiveProfile = profile
			if err := saveState(paths, state); err != nil {
				return "", err
			}
		}
	}

	first := "Initialized vibepack config at " + paths.ConfigFile
	if options.DryRun {
		first = "[dry-run] Would initialize vibepack config at " + paths.ConfigFile
	}
	detected := "(none yet)"
	if len(installed) > 0 {
		detected = strings.Join(installed, ", ")
	}
	lines := []string{first, "Detected harnesses: " + detected, "Packs: " + strings.Join(config.Packs, ", ")}
	if profile != "" {
		lines = append(lines, "Active profile: "+profile)
	}

	if !options.NoSync {
		syncOptions := SyncOptions{DryRun: options.DryRun, Offline: options.Offline, Profile: ProfileRequest{Set: true, None: profile == "", Name: profile}}
		if options.DryRun {
			syncOptions.ConfigOverride = &config
		}
		report, err := runSync(paths, syncOptions)
		if err != nil {
			return "", err
		}
		lines = append(lines, "", formatSyncReport(report))
	}
	return strings.Join(lines, "\n"), nil
}

var repoSlugPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

func normalizeRepoSlug(raw string) (string, error) {
	cleaned := strings.TrimPrefix(raw, "gh:")
	if !repoSlugPattern.MatchString(cleaned) {
		return "", fmt.Errorf(`Invalid GitHub repository "%s". Expected format: owner/repo`, raw)
	}
	return cleaned, nil
}

func getRemoteWorkDir(paths Paths, repoSlug string) string {
	return filepath.Join(paths.CacheDir, "remote", strings.Replace(repoSlug, "/", "__", 1))
}

func cloneOrFetchRemote(repoSlug, workDir, cloneURLOverride string) error {
	if err := ensureDir(filepath.Dir(workDir)); err != nil {
		return err
	}
	git := func(args ...string) ExecResult { return runCommand("git", args, ExecOptions{}) }
	if fileExists(filepath.Join(workDir, ".git")) {
		if res := git("-C", workDir, "fetch", "--quiet", "origin"); !res.OK {
			return fmt.Errorf("Failed to fetch %s: %s", repoSlug, res.Stderr)
		}
		git("-C", workDir, "pull", "--ff-only", "--quiet")
		return nil
	}
	var res ExecResult
	if cloneURLOverride != "" {
		res = git("clone", "--quiet", cloneURLOverride, workDir)
	} else {
		res = git("clone", "--quiet", "git@github.com:"+repoSlug+".git", workDir)
		if !res.OK {
			res = git("clone", "--quiet", "https://github.com/"+repoSlug+".git", workDir)
		}
	}
	if !res.OK {
		return fmt.Errorf("Could not clone %s. Make sure the repo exists and you have access (or create it with `gh repo create %s --private`).\n%s", repoSlug, repoSlug, res.Stderr)
	}
	return nil
}

func remoteBranchOrMain(remote *RemoteConfig) string {
	if remote != nil && remote.Branch != "" {
		return remote.Branch
	}
	return "main"
}

func runPush(paths Paths, repoArg, cloneURLOverride string) (string, error) {
	config, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	if config == nil {
		return "", noConfigError(paths)
	}
	if repoArg == "" && config.Remote != nil {
		repoArg = config.Remote.Repo
	}
	repoSlug, err := normalizeRepoSlug(repoArg)
	if err != nil {
		return "", err
	}
	if config.Remote == nil || config.Remote.Repo != repoSlug {
		config.Remote = &RemoteConfig{Repo: repoSlug, Branch: remoteBranchOrMain(config.Remote)}
		if err := saveUserConfig(paths, config); err != nil {
			return "", err
		}
	}

	lock, err := loadLockfile(paths)
	if err != nil {
		return "", err
	}
	workDir := getRemoteWorkDir(paths, repoSlug)
	if err := cloneOrFetchRemote(repoSlug, workDir, cloneURLOverride); err != nil {
		return "", err
	}
	if err := writeJSONAtomic(filepath.Join(workDir, "config.json"), config, 0o644); err != nil {
		return "", err
	}
	if err := writeJSONAtomic(filepath.Join(workDir, "vibepack.lock.json"), lock, 0o644); err != nil {
		return "", err
	}

	git := func(args ...string) ExecResult {
		return runCommand("git", append([]string{"-C", workDir}, args...), ExecOptions{})
	}
	if git("status", "--porcelain").Stdout == "" {
		return fmt.Sprintf("Remote %s is already up to date.", repoSlug), nil
	}
	if res := git("add", "config.json", "vibepack.lock.json"); !res.OK {
		return "", fmt.Errorf("git add failed: %s", res.Stderr)
	}
	if res := git("commit", "-m", "chore: sync vibepack config and lockfile"); !res.OK {
		return "", fmt.Errorf("git commit failed: %s", res.Stderr)
	}
	if res := git("push"); !res.OK {
		return "", fmt.Errorf("git push failed: %s", res.Stderr)
	}

	profileNote := ""
	if profiles := listProfileNames(config); len(profiles) > 0 {
		profileNote = fmt.Sprintf(" (profiles: %s)", strings.Join(profiles, ", "))
	}
	return fmt.Sprintf("Pushed config.json%s and vibepack.lock.json to %s.", profileNote, repoSlug), nil
}

type PullOptions struct {
	DryRun           bool
	NoSync           bool
	Profile          ProfileRequest
	CloneURLOverride string
	Fetcher          Fetcher
	Which            func(cmd string) string
}

func runPull(paths Paths, repoArg string, options PullOptions) (string, error) {
	existing, err := loadUserConfig(paths)
	if err != nil {
		return "", err
	}
	prevState, err := loadState(paths)
	if err != nil {
		return "", err
	}
	if repoArg == "" && existing != nil && existing.Remote != nil {
		repoArg = existing.Remote.Repo
	}
	repoSlug, err := normalizeRepoSlug(repoArg)
	if err != nil {
		return "", err
	}
	workDir := getRemoteWorkDir(paths, repoSlug)
	if err := cloneOrFetchRemote(repoSlug, workDir, options.CloneURLOverride); err != nil {
		return "", err
	}

	var remoteConfig UserConfig
	found, err := readJSONFile(filepath.Join(workDir, "config.json"), &remoteConfig)
	if err != nil {
		return "", err
	}
	if !found {
		return "", fmt.Errorf("No config.json found in %s. Run `vibepack push %s` from your primary machine first.", repoSlug, repoSlug)
	}
	remoteLock := createEmptyLockfile()
	hasLock, err := readJSONFile(filepath.Join(workDir, "vibepack.lock.json"), &remoteLock)
	if err != nil {
		return "", err
	}
	remoteConfig.Remote = &RemoteConfig{Repo: repoSlug, Branch: remoteBranchOrMain(remoteConfig.Remote)}

	// Check the requested or saved profile against the pulled config before writing anything locally.
	targetProfile, err := resolveActiveProfile(options.Profile, prevState.ActiveProfile)
	if err != nil {
		return "", err
	}
	if _, err := resolveEffectiveConfig(&remoteConfig, targetProfile); err != nil {
		return "", err
	}

	if !options.DryRun {
		if err := saveUserConfig(paths, &remoteConfig); err != nil {
			return "", err
		}
		if hasLock {
			if err := saveLockfile(paths, remoteLock); err != nil {
				return "", err
			}
		}
		if options.Profile.Set {
			prevState.ActiveProfile = targetProfile
			if err := saveState(paths, prevState); err != nil {
				return "", err
			}
		}
	}

	verb := "Pulled"
	if options.DryRun {
		verb = "[dry-run] Would pull"
	}
	lockNote, profileNote := "", ""
	if hasLock {
		lockNote = " + pinned lockfile"
	}
	if targetProfile != "" {
		profileNote = fmt.Sprintf(" [profile: %s]", targetProfile)
	}
	lines := []string{fmt.Sprintf("%s vibepack config%s from %s%s.", verb, lockNote, repoSlug, profileNote)}
	if !options.NoSync {
		syncOptions := SyncOptions{DryRun: options.DryRun, Profile: ProfileRequest{Set: true, None: targetProfile == "", Name: targetProfile}, Fetcher: options.Fetcher, Which: options.Which}
		if options.DryRun {
			syncOptions.ConfigOverride = &remoteConfig
		}
		report, err := runSync(paths, syncOptions)
		if err != nil {
			return "", err
		}
		lines = append(lines, "", formatSyncReport(report))
	}
	return strings.Join(lines, "\n"), nil
}
