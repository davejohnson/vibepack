package app

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

const listingRepo = "davejohnson/vibepack"

// Run runs a command; tests replace it to stand in for git and gh.
type Run func(cmd string, args []string) ExecResult

type PublishReport struct {
	Name        string
	Version     string
	Description string
	Contents    []PackContentLine
	// owner/repo on GitHub, when the pack's origin remote points there
	Repo          string
	FollowCommand string
	// Prefilled request to list the pack on vibepack.sh; only set when nothing blocks sharing
	ListingURL string
	// Things that stop other people following the pack
	Problems []string
	// Things worth knowing that do not stop sharing
	Notes []string
}

var githubRemote = regexp.MustCompile(`github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$`)

// parseGithubRemote returns owner/repo for a GitHub remote URL, or "".
func parseGithubRemote(url string) string {
	m := githubRemote.FindStringSubmatch(strings.TrimSpace(url))
	if m == nil {
		return ""
	}
	return m[1] + "/" + m[2]
}

func insideDir(target, dir string) bool {
	return target == dir || strings.HasPrefix(target, dir+string(filepath.Separator))
}

// includeProblem says why followers could not get an included pack, or "" when they can. It reads only local files.
func includeProblem(entry, packDir, repoTop string) string {
	if strings.HasPrefix(entry, "builtin:") {
		if contains(builtinOrder, strings.TrimPrefix(entry, "builtin:")) {
			return ""
		}
		return "but there is no built-in pack of that name."
	}
	if !isRelativeInclude(entry) {
		return "which is not allowed. A pack can include built-in packs and packs in this repository by a path starting ./ or ../. Tell followers to add anything else themselves."
	}
	target := filepath.Join(packDir, entry)
	if !fileExists(target) {
		return "but that folder does not exist."
	}
	real, err := realPath(target)
	if err != nil || !insideDir(real, repoTop) {
		return "which followers cannot get because it is outside this repository."
	}
	if real == packDir {
		return "which is this pack itself."
	}
	if !isDir(real) {
		return "which is a file, not a pack folder."
	}
	rel, _ := filepath.Rel(repoTop, real)
	for _, segment := range strings.Split(filepath.ToSlash(rel), "/") {
		if segment != "" && segment != "." && !isSafeFolderName(segment) {
			return "but its folder name is not usable. " + safeFolderNameRule
		}
	}
	if _, err := loadPackFromDir(real, "local:.", &RepoInfo{RepoDir: repoTop}); err != nil {
		return "which followers could not load. " + err.Error()
	}
	return ""
}

// includeProblems checks a pack's includes and, through them, its neighbours'
// includes, the way a follower's machine will load them. It reads only local files.
func includeProblems(packDir, repoTop string, chain []string, checked map[string]bool) []string {
	label := func(dir string) string {
		rel, _ := filepath.Rel(repoTop, dir)
		if rel == "." || rel == "" {
			return "the pack at the top of the repository"
		}
		return filepath.ToSlash(rel)
	}
	if contains(chain, packDir) {
		labels := []string{}
		for _, dir := range append(append([]string{}, chain...), packDir) {
			labels = append(labels, label(dir))
		}
		return []string{fmt.Sprintf("Its includes go round in a loop: %s. Followers could not add it.", strings.Join(labels, " -> "))}
	}
	if checked[packDir] {
		return nil
	}
	checked[packDir] = true
	pack, err := loadPackFromDir(packDir, "local:.", nil)
	if err != nil {
		return nil
	}
	who := "It"
	if len(chain) > 0 {
		who = "Its included pack " + label(packDir)
	}
	problems := []string{}
	for _, entry := range pack.Manifest.Includes {
		if problem := includeProblem(entry, packDir, repoTop); problem != "" {
			problems = append(problems, fmt.Sprintf(`%s includes "%s", %s`, who, entry, problem))
		} else if !strings.HasPrefix(entry, "builtin:") {
			real, _ := realPath(filepath.Join(packDir, entry))
			problems = append(problems, includeProblems(real, repoTop, append(append([]string{}, chain...), packDir), checked)...)
		}
	}
	return problems
}

// formEncode encodes a value the way URLSearchParams does.
func formEncode(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', strings.IndexByte("*-._", c) >= 0:
			b.WriteByte(c)
		case c == ' ':
			b.WriteByte('+')
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

// runPublish checks that the pack in dir can be followed by other people and
// works out how. Read-only: it changes nothing locally and sends nothing anywhere.
func runPublish(dir string, run Run) (PublishReport, error) {
	if run == nil {
		run = func(cmd string, args []string) ExecResult { return runCommand(cmd, args, ExecOptions{}) }
	}
	absDir, err := realPath(absPath(dir))
	if err != nil {
		return PublishReport{}, err
	}
	pack, err := loadPackFromDir(absDir, "local:.", nil)
	if err != nil {
		return PublishReport{}, err
	}
	hasManifest := fileExists(filepath.Join(absDir, "vibepack.json"))

	report := PublishReport{Name: pack.Manifest.Name, Version: pack.Manifest.Version, Contents: describePackContents(pack), Problems: []string{}, Notes: []string{}}
	if hasManifest {
		report.Description = pack.Manifest.Description
	}

	if len(report.Contents) == 0 {
		report.Problems = append(report.Problems, "This pack is empty. Add a skills folder, a guidance folder or a vibepack.json first.")
	}
	starterLeft := false
	for _, s := range pack.Skills {
		starterLeft = starterLeft || s.Name == starterSkill
	}
	for _, g := range pack.Guidance {
		starterLeft = starterLeft || g.RelativePath == starterGuidance
	}
	for _, r := range pack.Rules {
		starterLeft = starterLeft || strings.Contains(r.Content, starterRuleMarker)
	}
	if starterLeft {
		report.Problems = append(report.Problems, "The starter examples from `vibepack new` are still here. Replace or delete the example rule, skill and guidance so followers do not get placeholders.")
	}
	if !hasManifest {
		report.Notes = append(report.Notes, "No vibepack.json, which is fine for skills and guidance. Add one to set a name, version and description, or to include rules, MCP servers or permissions.")
	}

	git := func(args ...string) ExecResult { return run("git", append([]string{"-C", absDir}, args...)) }
	top := git("rev-parse", "--show-toplevel")
	if !top.OK {
		report.Problems = append(report.Problems, "This folder is not a git repository. A pack is shared as a GitHub repository.")
		return report, nil
	}
	repoTop, err := realPath(top.Stdout)
	if err != nil {
		return report, err
	}
	rel, _ := filepath.Rel(repoTop, absDir)
	subpath := filepath.ToSlash(rel)
	if subpath == "." {
		subpath = ""
	}
	if subpath != "" {
		for _, segment := range strings.Split(subpath, "/") {
			if !isSafeFolderName(segment) {
				report.Problems = append(report.Problems, fmt.Sprintf(`The pack's folder is "%s". %s Rename the folder.`, subpath, safeFolderNameRule))
				break
			}
		}
	}
	if _, err := loadPackFromDir(absDir, "local:.", &RepoInfo{RepoDir: repoTop}); err != nil {
		report.Problems = append(report.Problems, "Followers could not load it. "+err.Error())
	}
	report.Problems = append(report.Problems, includeProblems(absDir, repoTop, nil, map[string]bool{})...)

	remote := git("remote", "get-url", "origin")
	repo := ""
	if remote.OK {
		repo = parseGithubRemote(remote.Stdout)
	}
	if repo == "" {
		if remote.OK {
			report.Problems = append(report.Problems, fmt.Sprintf("The origin remote (%s) is not on GitHub. Packs are followed from GitHub.", remote.Stdout))
		} else {
			report.Problems = append(report.Problems, "This repository has no origin remote. Push it to GitHub first.")
		}
		return report, nil
	}
	report.Repo = repo

	if dirty := git("status", "--porcelain"); dirty.OK && dirty.Stdout != "" {
		report.Notes = append(report.Notes, "You have uncommitted changes. Followers only get what is committed and pushed.")
	}
	if ahead := git("rev-list", "--count", "@{upstream}..HEAD"); !ahead.OK {
		report.Notes = append(report.Notes, "This branch has not been pushed yet. Followers only get what is pushed.")
	} else if ahead.Stdout != "0" {
		report.Notes = append(report.Notes, fmt.Sprintf("%s commit(s) are not pushed yet. Followers only get what is pushed.", ahead.Stdout))
	}

	knownPrivate := false
	visibility := run("gh", []string{"repo", "view", repo, "--json", "visibility", "--jq", ".visibility"})
	if visibility.OK && visibility.Stdout != "" {
		if strings.ToUpper(visibility.Stdout) != "PUBLIC" {
			knownPrivate = true
			report.Notes = append(report.Notes, "The repository is private. People you have given access can follow it, but it cannot be listed on vibepack.sh.")
		}
	} else {
		report.Notes = append(report.Notes, "Could not check whether the repository is public (the gh command was unavailable or refused).")
	}

	if len(report.Problems) == 0 {
		ref := repo
		if subpath != "" {
			ref += "/" + subpath
		}
		report.FollowCommand = "vibepack add gh:" + ref
		if !knownPrivate {
			body := []string{"Please list this pack on vibepack.sh.", "", "Repository: https://github.com/" + repo, "Follow line: " + report.FollowCommand, "", "What it installs:"}
			for _, c := range report.Contents {
				body = append(body, fmt.Sprintf("- %s: %s", c.Label, c.Detail))
			}
			report.ListingURL = fmt.Sprintf("https://github.com/%s/issues/new?title=%s&body=%s", listingRepo, formEncode("List pack: "+ref), formEncode(strings.Join(body, "\n")))
		}
	}
	return report, nil
}

func formatPublishReport(report PublishReport) string {
	out := []string{report.Name}
	if report.Version != "local" {
		out = []string{report.Name + " " + report.Version}
	}
	if report.Description != "" {
		out = append(out, report.Description)
	}
	out = append(out, "", "What followers get:")
	if len(report.Contents) == 0 {
		out = append(out, "  Nothing yet.")
	}
	width := 0
	for _, c := range report.Contents {
		width = max(width, len(c.Label))
	}
	for _, c := range report.Contents {
		out = append(out, fmt.Sprintf("  %-*s  %s", width, c.Label, c.Detail))
	}
	if len(report.Problems) > 0 {
		out = append(out, "", "Fix before sharing:")
		for _, p := range report.Problems {
			out = append(out, "  - "+p)
		}
	}
	if len(report.Notes) > 0 {
		out = append(out, "", "Worth knowing:")
		for _, n := range report.Notes {
			out = append(out, "  - "+n)
		}
	}
	if report.FollowCommand != "" {
		out = append(out, "", "Anyone can follow this pack with:", "  "+report.FollowCommand)
	}
	if report.ListingURL != "" {
		out = append(out, "", "To ask for it to be listed on vibepack.sh, open:", "  "+report.ListingURL)
	}
	if len(report.Problems) == 0 {
		out = append(out, "", "Nothing was changed or sent.")
	}
	return strings.Join(out, "\n")
}
