package app

import (
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// makePackRepo is a real git repository holding a one-skill pack, with a real pushed upstream.
func makePackRepo(t *testing.T, remoteURL string) string {
	t.Helper()
	upstream := tempDir(t)
	git(t, upstream, "init", "--quiet", "--bare")
	dir := tempDir(t)
	write(t, filepath.Join(dir, "skills", "tidy", "SKILL.md"), "---\nname: tidy\ndescription: x\n---\n")
	git(t, dir, "init", "--quiet", "-b", "main")
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "--quiet", "-m", "pack")
	git(t, dir, "remote", "add", "origin", upstream)
	git(t, dir, "push", "--quiet", "-u", "origin", "main")
	// Point origin at GitHub for the report while keeping the pushed upstream branch.
	git(t, dir, "remote", "set-url", "origin", remoteURL)
	return dir
}

const githubPackRemote = "git@github.com:someone/my-pack.git"

// runWithVisibility is real git, with the gh visibility lookup answered by the test. "" means gh is unavailable.
func runWithVisibility(visibility string) Run {
	return func(cmd string, args []string) ExecResult {
		if cmd != "gh" {
			return runCommand(cmd, args, ExecOptions{})
		}
		if visibility == "" {
			return ExecResult{OK: false, Status: 1, Stderr: "gh: not found"}
		}
		return ExecResult{OK: true, Stdout: visibility}
	}
}

func TestParseGithubRemote(t *testing.T) {
	equal(t, parseGithubRemote("git@github.com:someone/my-pack.git"), "someone/my-pack")
	equal(t, parseGithubRemote("https://github.com/someone/my.pack"), "someone/my.pack")
	equal(t, parseGithubRemote("https://gitlab.com/someone/my-pack.git"), "")
}

func TestPublishPublicPackGetsFollowLineAndListingRequest(t *testing.T) {
	report := v(runPublish(makePackRepo(t, githubPackRemote), runWithVisibility("PUBLIC")))
	equal(t, report.Problems, []string{})
	equal(t, report.Contents, []PackContentLine{{Label: "Skills", Detail: "tidy"}})
	equal(t, report.FollowCommand, "vibepack add gh:someone/my-pack")
	listing := v(url.Parse(report.ListingURL))
	equal(t, listing.Path, "/davejohnson/vibepack/issues/new")
	equal(t, listing.Query().Get("title"), "List pack: someone/my-pack")
	hasText(t, listing.Query().Get("body"), "- Skills: tidy")
	hasText(t, formatPublishReport(report), "Nothing was changed or sent.")
}

func TestPublishPrivatePackCanBeFollowedButNotListed(t *testing.T) {
	report := v(runPublish(makePackRepo(t, githubPackRemote), runWithVisibility("PRIVATE")))
	equal(t, report.Problems, []string{})
	if report.FollowCommand == "" {
		t.Fatal("no follow command")
	}
	equal(t, report.ListingURL, "")
	hasText(t, strings.Join(report.Notes, " "), "private")
}

func TestPublishSaysWhenItCannotCheckVisibilityAndWarnsAboutUnpushedWork(t *testing.T) {
	dir := makePackRepo(t, githubPackRemote)
	write(t, filepath.Join(dir, "skills", "tidy", "notes.md"), "draft")
	report := v(runPublish(dir, runWithVisibility("")))
	hasText(t, strings.Join(report.Notes, " "), "Could not check", "uncommitted")
	if report.ListingURL == "" {
		t.Fatal("no listing link")
	}
}

func TestPublishBlocksPacksNotOnGithubAndNamesNestedFolders(t *testing.T) {
	elsewhere := v(runPublish(makePackRepo(t, "https://gitlab.com/someone/my-pack.git"), runWithVisibility("PUBLIC")))
	hasText(t, strings.Join(elsewhere.Problems, " "), "not on GitHub")
	equal(t, elsewhere.FollowCommand, "")

	nested := filepath.Join(makePackRepo(t, githubPackRemote), "inner")
	write(t, filepath.Join(nested, "guidance", "a.md"), "a")
	report := v(runPublish(nested, runWithVisibility("PUBLIC")))
	equal(t, report.Problems, []string{})
	if !regexp.MustCompile(`^vibepack add gh:[^/]+/[^/]+/inner$`).MatchString(report.FollowCommand) {
		t.Fatalf("follow command %q does not name the folder", report.FollowCommand)
	}
}

func TestPublishRefusesAnEmptyFolder(t *testing.T) {
	_, err := runPublish(tempDir(t), runWithVisibility("PUBLIC"))
	wantErr(t, err, "neither vibepack.json")
}
