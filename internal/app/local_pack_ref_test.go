package app

import (
	"os"
	"path/filepath"
	"testing"
)

func makeLocalPack(t *testing.T) string {
	t.Helper()
	dir := tempDir(t)
	write(t, filepath.Join(dir, "skills", "tidy", "SKILL.md"), "# tidy\n")
	return dir
}

var noSync = ManageOptions{NoSync: true}

func TestLocalPackAddedByRelativePathStillSyncsFromAnotherFolder(t *testing.T) {
	paths := makeHome(t, []string{})
	packDir := makeLocalPack(t)

	t.Chdir(packDir)
	v(runAddPack(paths, "local:.", noSync))
	equal(t, configPacks(t, paths), []string{"local:" + packDir})

	t.Chdir(tempDir(t))
	v(runSync(paths, offline))
	if !fileExists(filepath.Join(paths.Claude.SkillsDir, "tidy", "SKILL.md")) {
		t.Fatal("skill was not installed")
	}
}

func TestLocalPackPathsAreStoredAbsolute(t *testing.T) {
	packDir := makeLocalPack(t)
	inside := filepath.Join(packDir, "skills")
	tmp := v(filepath.EvalSymlinks(os.TempDir()))

	for _, c := range [][2]string{
		{packDir, "."}, {packDir, "./"}, {inside, ".."}, {inside, "../"}, {inside, "local:.."},
		{tmp, packDir}, {tmp, "local:" + packDir},
	} {
		paths := makeHome(t, []string{})
		t.Chdir(c[0])
		v(runAddPack(paths, c[1], noSync))
		equal(t, configPacks(t, paths), []string{"local:" + packDir}, c[1], "from", c[0])
	}

	paths := makeHome(t, []string{})
	must(t, copyTree(packDir, filepath.Join(paths.HomeDir, "my-pack"), false))
	v(runAddPack(paths, "local:~/my-pack", noSync))
	equal(t, configPacks(t, paths), []string{"local:~/my-pack"})
}

func TestInitStoresAnAbsolutePathForARelativePack(t *testing.T) {
	paths := makeHome(t, nil)
	packDir := makeLocalPack(t)
	t.Chdir(packDir)
	v(runInit(paths, InitOptions{Packs: []string{"local:."}, NoSync: true}))
	equal(t, configPacks(t, paths), []string{"local:" + packDir})
}

func TestLocalPackIsRemovedByRelativePath(t *testing.T) {
	paths := makeHome(t, []string{})
	packDir := makeLocalPack(t)
	t.Chdir(packDir)
	v(runAddPack(paths, "local:.", noSync))
	v(runRemovePack(paths, "local:.", noSync))
	equal(t, configPacks(t, paths), []string{})

	// One an older version stored as relative.
	config := v(loadUserConfig(paths))
	config.Packs = []string{"local:."}
	write(t, paths.ConfigFile, CompactJSON(config))
	v(runRemovePack(paths, "local:.", noSync))
	equal(t, configPacks(t, paths), []string{})
}
