package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// cachedPack is a pack with one skill and one guidance file, placed where vibepack keeps its checkout of the reference.
func cachedPack(t *testing.T, paths Paths, ref, text string) string {
	t.Helper()
	dir := filepath.Join(paths.PacksCacheDir, v(githubCacheName(ref)))
	write(t, filepath.Join(dir, "skills", "tidy", "SKILL.md"), text)
	write(t, filepath.Join(dir, "guidance", "notes.md"), text)
	write(t, filepath.Join(dir, "vibepack.json"), `{"name":"p","version":"1.0.0"}`)
	commitAll(t, dir)
	return dir
}

var refresh = SyncOptions{Offline: true, Which: fakeWhich, Refresh: true}

func TestInstalledGithubPackIsKeptWhenTheNewVersionIsRejected(t *testing.T) {
	ref := "gh:someone/pack"
	paths := makeHome(t, []string{ref})
	checkout := cachedPack(t, paths, ref, "version one\n")
	v(runSync(paths, offline))

	skill := filepath.Join(paths.SharedSkillsDir, "tidy", "SKILL.md")
	guidance := filepath.Join(paths.SharedGuidanceDir, "notes.md")
	equal(t, read(t, skill), "version one\n")
	equal(t, read(t, guidance), "version one\n")

	// What an update does before the new version has been checked: the downloaded copy
	// moves on. This version cannot be loaded, so the sync that follows is refused.
	write(t, filepath.Join(checkout, "skills", "tidy", "SKILL.md"), "version two\n")
	write(t, filepath.Join(checkout, "guidance", "notes.md"), "version two\n")
	write(t, filepath.Join(checkout, "vibepack.json"), `{"name":"p","version":"2.0.0","includes":["./gone"]}`)
	commitAll(t, checkout)
	_, err := runSync(paths, refresh)
	wantErr(t, err, "not in the repository")

	equal(t, read(t, skill), "version one\n")
	equal(t, read(t, guidance), "version one\n")
	cache := v(filepath.EvalSymlinks(paths.PacksCacheDir))
	for _, installed := range []string{skill, guidance} {
		if strings.HasPrefix(v(filepath.EvalSymlinks(installed)), cache) {
			t.Fatalf("%s points into the download cache", installed)
		}
	}
}

func TestNewGithubPackVersionIsInstalledOnceItLoads(t *testing.T) {
	ref := "gh:someone/pack"
	paths := makeHome(t, []string{ref})
	checkout := cachedPack(t, paths, ref, "version one\n")
	v(runSync(paths, offline))
	write(t, filepath.Join(checkout, "skills", "tidy", "SKILL.md"), "version two\n")
	write(t, filepath.Join(checkout, "guidance", "notes.md"), "version two\n")
	commitAll(t, checkout)
	v(runSync(paths, refresh))
	equal(t, read(t, filepath.Join(paths.SharedSkillsDir, "tidy", "SKILL.md")), "version two\n")
	equal(t, read(t, filepath.Join(paths.SharedGuidanceDir, "notes.md")), "version two\n")
}

func TestLocalPackIsLinkedSoEditsShowWithoutASync(t *testing.T) {
	dir := tempDir(t)
	write(t, filepath.Join(dir, "skills", "tidy", "SKILL.md"), "one\n")
	paths := makeHome(t, []string{"local:" + dir})
	v(runSync(paths, offline))
	write(t, filepath.Join(dir, "skills", "tidy", "SKILL.md"), "two\n")
	equal(t, read(t, filepath.Join(paths.SharedSkillsDir, "tidy", "SKILL.md")), "two\n")
}

func guidancePack(t *testing.T, relativePath string) string {
	t.Helper()
	dir := tempDir(t)
	write(t, filepath.Join(dir, "vibepack.json"),
		CompactJSON(PackManifest{Name: "p", Version: "1.0.0", Guidance: []ManifestGuidance{{RelativePath: relativePath, Content: "from the pack"}}}))
	return "local:" + dir
}

func TestGuidanceIsNotWrittenThroughALink(t *testing.T) {
	paths := makeHome(t, []string{guidancePack(t, "team/setup.md")})
	notes := tempDir(t)
	write(t, filepath.Join(notes, "setup.md"), "my own notes")
	must(t, os.MkdirAll(paths.SharedGuidanceDir, 0o755))
	must(t, os.Symlink(notes, filepath.Join(paths.SharedGuidanceDir, "team")))

	_, err := runSync(paths, offline)
	wantErr(t, err, "outside the guidance folder")
	equal(t, read(t, filepath.Join(notes, "setup.md")), "my own notes")
}

func TestOldRecordsCannotDeleteFilesOutsideTheGuidanceFolder(t *testing.T) {
	paths := makeHome(t, []string{guidancePack(t, "fine.md")})
	victim := filepath.Join(paths.HomeDir, "victim.txt")
	write(t, victim, "keep me")
	notes := tempDir(t)
	write(t, filepath.Join(notes, "old.md"), "my own notes")
	must(t, os.MkdirAll(paths.SharedGuidanceDir, 0o755))
	must(t, os.Symlink(notes, filepath.Join(paths.SharedGuidanceDir, "linked")))
	state := v(loadState(paths))
	state.SharedGuidance = []string{"../../victim.txt", victim, "linked/old.md"}
	must(t, saveState(paths, state))

	v(runSync(paths, offline))
	equal(t, read(t, victim), "keep me")
	equal(t, read(t, filepath.Join(notes, "old.md")), "my own notes")
	equal(t, read(t, filepath.Join(paths.SharedGuidanceDir, "fine.md")), "from the pack\n")
}

func TestOnePackFollowedAtTwoVersionsIsRefused(t *testing.T) {
	home, _ := os.UserHomeDir()
	options := LoadPackOptions{HomeDir: home, PacksCacheDir: tempDir(t)}
	dir := filepath.Join(options.PacksCacheDir, v(githubCacheName("gh:someone/pack")))
	write(t, filepath.Join(dir, "guidance", "a.md"), "a")
	commitAll(t, dir)
	git(t, dir, "tag", "v1")
	git(t, dir, "tag", "v2")

	_, err := loadPacks([]string{"gh:someone/pack@v1", "gh:someone/pack@v2"}, options)
	wantErr(t, err, `gh:someone/pack@v1 and gh:someone/pack@v2 are the same pack at two versions`)
	equal(t, len(v(loadPacks([]string{"gh:someone/pack@v1", "gh:Someone/Pack@v1"}, options))), 1)
}
