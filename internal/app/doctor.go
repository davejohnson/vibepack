package app

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type DoctorSection struct {
	Title  string
	Checks []CheckResult
}

type DoctorReport struct {
	Sections []DoctorSection
	Passed   int
	Warned   int
	Failed   int
}

type DoctorOptions struct {
	Which                     func(cmd, envPath string) string
	Getenv                    func(name string) string
	SkipCrossReviewModelCheck bool
	Profile                   ProfileRequest
}

func failedReport(title, message string) DoctorReport {
	return DoctorReport{Sections: []DoctorSection{{title, []CheckResult{{"fail", message}}}}, Failed: 1}
}

func runDoctor(paths Paths, options DoctorOptions) (DoctorReport, error) {
	findBin := options.Which
	if findBin == nil {
		findBin = whichCommand
	}
	getenv := options.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	sections := []DoctorSection{}

	rawConfig, err := loadUserConfig(paths)
	if err != nil {
		return DoctorReport{}, err
	}
	if rawConfig == nil {
		return failedReport("Config", fmt.Sprintf("No vibepack config found at %s (run `vibepack init`)", paths.ConfigFile)), nil
	}

	state, err := loadState(paths)
	if err != nil {
		return DoctorReport{}, err
	}
	activeProfile, err := resolveActiveProfile(options.Profile, state.ActiveProfile)
	if err != nil {
		return failedReport("Profile", err.Error()), nil
	}
	effective, err := resolveEffectiveConfig(rawConfig, activeProfile)
	if err != nil {
		return failedReport("Profile", err.Error()), nil
	}
	config := effective.Config
	if activeProfile != "" {
		sections = append(sections, DoctorSection{"Profile", []CheckResult{{"pass", fmt.Sprintf(`active profile "%s"`, activeProfile)}}})
	}

	lock, err := loadLockfile(paths)
	if err != nil {
		return DoctorReport{}, err
	}
	exclude := []string{}
	for ref := range effective.ExcludePacks {
		exclude = append(exclude, ref)
	}
	packs, err := loadPacks(config.Packs, LoadPackOptions{HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Lockfile: &lock, Exclude: exclude})
	if err != nil {
		return DoctorReport{}, err
	}
	vibe := composeVibe(config, packs, effective.ExcludeMcps)
	resolution, err := resolveMcps(vibe.Mcps, lock, ResolveOptions{Offline: true})
	if err != nil {
		return DoctorReport{}, err
	}

	// 1. Prerequisites
	prereqChecks := []CheckResult{}
	for _, prereq := range vibe.Prerequisites {
		if resolved := findBin(prereq.Cmd, ""); resolved != "" {
			prereqChecks = append(prereqChecks, CheckResult{"pass", fmt.Sprintf("%s -> %s", prereq.Cmd, resolved)})
			if isTrue(prereq.CheckNonLoginPath) {
				if findBin(prereq.Cmd, "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin") != "" {
					prereqChecks = append(prereqChecks, CheckResult{"pass", prereq.Cmd + " is visible on standard non-login PATH"})
				} else {
					prereqChecks = append(prereqChecks, CheckResult{"warn", prereq.Cmd + " is not in /opt/homebrew/bin or /usr/local/bin; non-login MCP hosts may not find it"})
				}
			}
			continue
		}
		hint := ""
		if prereq.InstallHint != nil {
			hint = prereq.InstallHint.Linux
			if runtime.GOOS == "darwin" {
				hint = prereq.InstallHint.Macos
			}
		}
		suffix := ""
		if hint != "" {
			suffix = fmt.Sprintf(" (install: %s)", hint)
		}
		status := "warn"
		if isTrue(prereq.Required) {
			status = "fail"
		}
		prereqChecks = append(prereqChecks, CheckResult{status, fmt.Sprintf("%s not found on PATH%s", prereq.Cmd, suffix)})
	}
	if len(prereqChecks) > 0 {
		sections = append(sections, DoctorSection{"Prerequisites", prereqChecks})
	}

	// 2. MCP environment variables: presence only, values are never shown.
	envChecks := []CheckResult{}
	for _, mcp := range resolution.Pinned {
		for _, varName := range mcp.EnvVars {
			if getenv(varName) != "" {
				envChecks = append(envChecks, CheckResult{"pass", fmt.Sprintf(`MCP "%s" env %s is set`, mcp.Name, varName)})
			} else {
				envChecks = append(envChecks, CheckResult{"warn", fmt.Sprintf(`MCP "%s" requires env var %s (currently unset)`, mcp.Name, varName)})
			}
		}
	}
	if len(envChecks) > 0 {
		sections = append(sections, DoctorSection{"MCP Environment", envChecks})
	}

	// 3. GitHub sign-in, when gh is present
	if findBin("gh", "") != "" {
		check := CheckResult{"warn", "gh is not authenticated (run `gh auth login`)"}
		if runCommand("gh", []string{"auth", "status"}, ExecOptions{}).OK {
			check = CheckResult{"pass", "gh auth status succeeded"}
		}
		sections = append(sections, DoctorSection{"GitHub Auth", []CheckResult{check}})
	}

	// 4. Shared ~/.agents layer
	sharedChecks := []CheckResult{}
	for _, g := range vibe.Guidance {
		if fileExists(filepath.Join(paths.SharedGuidanceDir, g.RelativePath)) {
			sharedChecks = append(sharedChecks, CheckResult{"pass", fmt.Sprintf("guidance %s present", g.RelativePath)})
		} else {
			sharedChecks = append(sharedChecks, CheckResult{"fail", fmt.Sprintf("guidance %s missing (%s)", g.RelativePath, syncHint)})
		}
	}
	for _, s := range vibe.Skills {
		if fileExists(filepath.Join(paths.SharedSkillsDir, s.Name)) {
			sharedChecks = append(sharedChecks, CheckResult{"pass", fmt.Sprintf("shared skill %s linked", s.Name)})
		} else {
			sharedChecks = append(sharedChecks, CheckResult{"fail", fmt.Sprintf("shared skill %s missing (%s)", s.Name, syncHint)})
		}
	}
	if len(sharedChecks) > 0 {
		sections = append(sections, DoctorSection{"Shared (~/.agents)", sharedChecks})
	}

	// 5. Harnesses
	for _, det := range detectHarnesses(paths, func(cmd string) string { return findBin(cmd, "") }, config.Harnesses) {
		if !det.Installed {
			sections = append(sections, DoctorSection{det.ID, []CheckResult{{"pass", det.ID + " not installed (skipped)"}}})
			continue
		}
		switch det.ID {
		case "agy":
			checks := checkAgy(paths, vibe, resolution.Pinned)
			if runtime.GOOS == "linux" && findBin("unshare", "") != "" {
				if runCommand("unshare", []string{"--user", "true"}, ExecOptions{}).OK {
					checks = append(checks, CheckResult{"pass", "Linux unprivileged user namespaces available (supports agy auto mode)"})
				} else {
					checks = append(checks, CheckResult{"warn", "Linux unprivileged user namespaces blocked; agy auto mode may fail"})
				}
			}
			sections = append(sections, DoctorSection{"Antigravity (agy)", checks})
		case "claude":
			sections = append(sections, DoctorSection{"Claude Code", checkClaude(paths, vibe, resolution.Pinned)})
		case "codex":
			sections = append(sections, DoctorSection{"Codex", checkCodex(paths, vibe, resolution.Pinned)})
		}
	}

	// 6. Cross-review model check, when that skill is installed
	peerReviewScript := filepath.Join(paths.SharedSkillsDir, "cross-review", "scripts", "peer-review.sh")
	if !options.SkipCrossReviewModelCheck && fileExists(peerReviewScript) {
		res := runCommand(peerReviewScript, []string{"--check-models"}, ExecOptions{Timeout: 20 * time.Second})
		checks := []CheckResult{}
		if res.OK {
			checks = append(checks, CheckResult{"pass", "review level models are all offered by the installed CLIs"})
		} else {
			parts := []string{}
			for _, part := range []string{res.Stdout, res.Stderr} {
				if part != "" {
					parts = append(parts, part)
				}
			}
			outputLines := strings.Split(strings.Join(parts, "\n"), "\n")
			for _, line := range outputLines {
				line = strings.TrimSpace(line)
				if strings.HasPrefix(line, "outdated:") || strings.HasPrefix(line, "aging:") {
					checks = append(checks, CheckResult{"warn", line + " (see: peer-review.sh --list-models)"})
				}
			}
			if len(checks) == 0 {
				checks = append(checks, CheckResult{"warn", fmt.Sprintf("could not verify cross-review models (%s)", firstNonEmpty(outputLines[0], "non-zero exit"))})
			}
		}
		sections = append(sections, DoctorSection{"Cross-review models", checks})
	}

	report := DoctorReport{Sections: sections}
	for _, sec := range sections {
		for _, c := range sec.Checks {
			switch c.Status {
			case "pass":
				report.Passed++
			case "warn":
				report.Warned++
			default:
				report.Failed++
			}
		}
	}
	return report, nil
}

func formatDoctorReport(report DoctorReport) string {
	lines := []string{}
	for _, sec := range report.Sections {
		lines = append(lines, fmt.Sprintf("=== %s ===", sec.Title))
		for _, c := range sec.Checks {
			lines = append(lines, fmt.Sprintf("[%s] %s", strings.ToUpper(c.Status), c.Message))
		}
		lines = append(lines, "")
	}
	lines = append(lines, fmt.Sprintf("Summary: %d passed, %d warning(s), %d failed", report.Passed, report.Warned, report.Failed))
	return strings.Join(lines, "\n")
}
