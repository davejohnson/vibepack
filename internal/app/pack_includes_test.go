package app

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// writePack writes a pack with one guidance file named after it, plus any includes.
func writePack(t *testing.T, dir, name string, includes ...string) {
	t.Helper()
	write(t, filepath.Join(dir, "guidance", name+".md"), "# "+name+"\n")
	write(t, filepath.Join(dir, "vibepack.json"), CompactJSON(PackManifest{Name: name, Version: "1.0.0", Includes: includes}))
}

func commitHead(t *testing.T, dir string) string {
	t.Helper()
	commitAll(t, dir)
	return git(t, dir, "rev-parse", "HEAD")
}

func loadOptions(t *testing.T, cacheDir string) LoadPackOptions {
	t.Helper()
	if cacheDir == "" {
		cacheDir = tempDir(t)
	}
	home, _ := os.UserHomeDir()
	return LoadPackOptions{HomeDir: home, PacksCacheDir: cacheDir}
}

func cacheDirFor(t *testing.T, cacheDir, ref string) string {
	t.Helper()
	dir := filepath.Join(cacheDir, v(githubCacheName(ref)))
	must(t, os.MkdirAll(dir, 0o755))
	return dir
}

// cachedGithubRepo puts a repository holding several packs where vibepack keeps its
// checkout of gh:someone/packs/<folder>, so loading it needs no network.
func cachedGithubRepo(t *testing.T, cacheDir, folder string, build func(repo string)) string {
	t.Helper()
	repo := cacheDirFor(t, cacheDir, "gh:someone/packs/"+folder)
	build(repo)
	return commitHead(t, repo)
}

func names(packs []LoadedPack) []string {
	out := []string{}
	for _, p := range packs {
		out = append(out, p.Manifest.Name)
	}
	return out
}

func ids(packs []LoadedPack) []string {
	out := []string{}
	for _, p := range packs {
		out = append(out, p.ID)
	}
	return out
}

func included(packs []LoadedPack) []bool {
	out := []bool{}
	for _, p := range packs {
		out = append(out, p.IncludedBy != "")
	}
	return out
}

func inProfile(name string) SyncOptions {
	return SyncOptions{Offline: true, Which: fakeWhich, Profile: ProfileRequest{Set: true, Name: name}}
}

func setProfiles(t *testing.T, paths Paths, packs []string, profiles map[string]ProfileOverride, order ...string) {
	t.Helper()
	config := v(loadUserConfig(paths))
	if packs != nil {
		config.Packs = packs
	}
	for _, name := range order {
		config.Profiles.Set(name, profiles[name])
	}
	must(t, saveUserConfig(paths, config))
}

// publishRun answers gh and the origin lookup, and runs everything else for real.
func publishRun(cmd string, args []string) ExecResult {
	if cmd == "gh" {
		return ExecResult{OK: true, Stdout: "PUBLIC"}
	}
	if slices.Contains(args, "get-url") {
		return ExecResult{OK: true, Stdout: "git@github.com:someone/packs.git"}
	}
	return runCommand(cmd, args, ExecOptions{})
}

func publishIn(t *testing.T, dir string) (PublishReport, string) {
	t.Helper()
	report := v(runPublish(dir, publishRun))
	return report, strings.Join(report.Problems, " ")
}

func TestGithubRefAcceptsAFolderWithOrWithoutAPinnedRef(t *testing.T) {
	equal(t, v(parseGithubRef("gh:someone/packs")), GithubPackRef{Owner: "someone", Repo: "packs"})
	equal(t, v(parseGithubRef("gh:someone/packs/stacks/go@v2")), GithubPackRef{Owner: "someone", Repo: "packs", Subpath: "stacks/go", GitRef: "v2"})
}

func TestGithubRefRefusesAPathThatCouldLeaveTheRepository(t *testing.T) {
	for _, ref := range []string{"gh:someone/packs/..", "gh:someone/packs/a/../../b", "gh:someone/packs//a", "gh:someone/packs/./a"} {
		_, err := parseGithubRef(ref)
		wantErr(t, err, "folder inside the repository")
	}
}

func TestGithubPackLoadsFromAFolderAndRecordsTheCommit(t *testing.T) {
	cacheDir := tempDir(t)
	commit := cachedGithubRepo(t, cacheDir, "security", func(repo string) { writePack(t, filepath.Join(repo, "security"), "security") })

	pack := v(loadPacks([]string{"gh:someone/packs/security"}, loadOptions(t, cacheDir)))[0]
	equal(t, pack.ID, "gh:someone/packs/security")
	equal(t, len(pack.Guidance), 1)
	equal(t, pack.Guidance[0].RelativePath, "security.md")
	equal(t, pack.Commit, commit)
}

func TestGithubPackSaysWhenTheFolderIsMissing(t *testing.T) {
	cacheDir := tempDir(t)
	cachedGithubRepo(t, cacheDir, "missing", func(repo string) { writePack(t, filepath.Join(repo, "security"), "security") })
	_, err := loadPacks([]string{"gh:someone/packs/missing"}, loadOptions(t, cacheDir))
	wantErr(t, err, `no folder "missing"`)
}

func TestIncludedPacksComeOnceBeforeThePackThatIncludesThem(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "security"), "security", "../core")
	writePack(t, filepath.Join(root, "all"), "all", "../core", "../security", "builtin:cross-review")

	packs := v(loadPacks([]string{"local:" + filepath.Join(root, "all")}, loadOptions(t, "")))
	equal(t, names(packs), []string{"core", "security", "cross-review", "all"})
	equal(t, included(packs), []bool{true, true, true, false})
}

func TestPackAskedForDirectlyIsNotMarkedAsOnlyIncluded(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "all"), "all", "../core")

	packs := v(loadPacks([]string{"local:" + filepath.Join(root, "all"), "local:" + filepath.Join(root, "core")}, loadOptions(t, "")))
	equal(t, names(packs), []string{"core", "all"})
	equal(t, included(packs), []bool{false, false})
}

func TestPacksThatIncludeEachOtherStopWithTheChain(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "a"), "a", "../b")
	writePack(t, filepath.Join(root, "b"), "b", "../a")
	_, err := loadPacks([]string{"local:" + filepath.Join(root, "a")}, loadOptions(t, ""))
	wantErr(t, err, "in a loop: .*a -> .*b -> .*a")
}

func TestGithubNeighboursComeFromTheSameCheckoutAndCommit(t *testing.T) {
	cacheDir := tempDir(t)
	commit := cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core"), "core")
		writePack(t, filepath.Join(repo, "all"), "all", "../core")
	})
	pinned := filepath.Join(cacheDir, v(githubCacheName("gh:someone/packs/all@v1")))
	must(t, os.Rename(filepath.Join(cacheDir, v(githubCacheName("gh:someone/packs/all"))), pinned))
	git(t, pinned, "tag", "v1")

	packs := v(loadPacks([]string{"gh:someone/packs/all@v1"}, loadOptions(t, cacheDir)))
	equal(t, ids(packs), []string{"gh:someone/packs/core@v1", "gh:someone/packs/all@v1"})
	equal(t, []string{packs[0].Commit, packs[1].Commit}, []string{commit, commit})
}

func TestGithubPackIncludeCannotLeaveTheRepositoryOrReadTheFollowersDisk(t *testing.T) {
	for _, c := range [][2]string{
		{"../../elsewhere", "outside its repository"},
		{"local:/etc", "not allowed"},
		{"/etc", "not allowed"},
		{"~/.ssh", "not allowed"},
		{"someone/other", "not allowed"},
		{"gh:someone/other", "not allowed"},
	} {
		cacheDir := tempDir(t)
		cachedGithubRepo(t, cacheDir, "all", func(repo string) { writePack(t, filepath.Join(repo, "all"), "all", c[0]) })
		_, err := loadPacks([]string{"gh:someone/packs/all"}, loadOptions(t, cacheDir))
		wantErr(t, err, c[1])
	}
}

func TestAddingABundleInstallsAndPinsItsIncludedPacks(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "all"), "all", "../core")
	paths := makeHome(t, []string{})
	all, core := "local:"+filepath.Join(root, "all"), "local:"+filepath.Join(root, "core")

	v(runAddPack(paths, all, noSync))
	equal(t, configPacks(t, paths), []string{all})

	report := v(runSync(paths, offline))
	for _, name := range []string{"core.md", "all.md"} {
		equal(t, fileExists(filepath.Join(paths.HomeDir, ".agents", "guidance", name)), true, name)
	}
	// A neighbour comes from the including pack's own checkout, so the one pin covers both.
	equal(t, v(loadLockfile(paths)).Packs.Keys(), []string{all})
	hasText(t, formatSyncReport(report), core+" (included by "+all+")")
}

func TestPublishFollowLineNamesTheFolder(t *testing.T) {
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "core"), "core")
	writePack(t, filepath.Join(repo, "stacks", "go"), "go", "../../core", "builtin:cross-review")
	commitAll(t, repo)

	report, _ := publishIn(t, filepath.Join(repo, "stacks", "go"))
	equal(t, report.Problems, []string{})
	equal(t, report.FollowCommand, "vibepack add gh:someone/packs/stacks/go")
	equal(t, report.Contents[0], PackContentLine{Label: "Includes", Detail: "../../core and builtin:cross-review"})
}

func TestPublishBlocksIncludesFollowersCouldNotGet(t *testing.T) {
	outside := tempDir(t)
	writePack(t, outside, "outside")
	// The outside pack must sit beside the repository for ../../<name> to reach it.
	parent := tempDir(t)
	repo := filepath.Join(parent, "repo")
	beside := filepath.Join(parent, "beside")
	must(t, os.Rename(outside, beside))
	writePack(t, filepath.Join(repo, "go"), "go", "../../beside", "local:/somewhere", "../gone")
	commitAll(t, repo)

	report, problems := publishIn(t, filepath.Join(repo, "go"))
	equal(t, report.FollowCommand, "")
	equal(t, len(report.Problems), 3, problems)
	hasText(t, problems, "followers cannot get", `"../gone", but that folder does not exist`)
}

func TestGithubPackFolderOrNeighbourCannotBeALinkToElsewhere(t *testing.T) {
	outside := tempDir(t)
	writePack(t, outside, "outside")

	direct := tempDir(t)
	cachedGithubRepo(t, direct, "security", func(repo string) { must(t, os.Symlink(outside, filepath.Join(repo, "security"))) })
	_, err := loadPacks([]string{"gh:someone/packs/security"}, loadOptions(t, direct))
	wantErr(t, err, "outside its repository")

	viaInclude := tempDir(t)
	cachedGithubRepo(t, viaInclude, "all", func(repo string) {
		must(t, os.Symlink(outside, filepath.Join(repo, "core")))
		writePack(t, filepath.Join(repo, "all"), "all", "../core")
	})
	_, err = loadPacks([]string{"gh:someone/packs/all"}, loadOptions(t, viaInclude))
	wantErr(t, err, "outside its repository")
}

func TestGithubRefRefusesFolderNamesUnsafeInAShell(t *testing.T) {
	for _, ref := range []string{"gh:someone/packs/team tools", "gh:someone/packs/a;b", "gh:someone/packs/$(x)", "gh:someone/packs/a`b`"} {
		_, err := parseGithubRef(ref)
		wantErr(t, err, "letters, numbers")
	}
}

func TestEachRepositoryFolderAndPinnedRefHasItsOwnCheckout(t *testing.T) {
	refs := []string{"gh:org/packs/core", "gh:org/packs__core", "gh:org/packs/core@v1", "gh:org/packs/core@v2", "gh:org/packs@core", "gh:org/packs"}
	distinct := map[string]bool{}
	for _, ref := range refs {
		name := v(githubCacheName(ref))
		distinct[name] = true
		if strings.ContainsAny(name, `/\`) {
			t.Fatalf("%s is not a single folder name", name)
		}
	}
	equal(t, len(distinct), len(refs)-1)
	// A pack at the top of its repository keeps the checkout it always had, pinned or not,
	// so upgrading vibepack does not force a fresh download.
	equal(t, v(githubCacheName("gh:org/packs")), "org__packs")
	equal(t, v(githubCacheName("gh:org/packs@core")), "org__packs")
}

func TestDirectlyFollowedCopyAndItsPinWinWhateverTheOrder(t *testing.T) {
	cacheDir := tempDir(t)
	coreCommit := cachedGithubRepo(t, cacheDir, "core", func(repo string) { writePack(t, filepath.Join(repo, "core"), "core") })
	allCommit := cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core"), "core")
		write(t, filepath.Join(repo, "core", "guidance", "newer.md"), "newer")
		writePack(t, filepath.Join(repo, "all"), "all", "../core")
	})
	if coreCommit == allCommit {
		t.Fatal("the two checkouts should differ")
	}

	for _, order := range [][]string{
		{"gh:someone/packs/all", "gh:someone/packs/core"},
		{"gh:someone/packs/core", "gh:someone/packs/all"},
	} {
		packs := v(loadPacks(order, loadOptions(t, cacheDir)))
		var core []LoadedPack
		for _, p := range packs {
			if p.ID == "gh:someone/packs/core" {
				core = append(core, p)
			}
		}
		equal(t, len(core), 1, strings.Join(order, ","))
		equal(t, core[0].Commit, coreCommit)
		equal(t, core[0].IncludedBy, "")
		equal(t, packs[len(packs)-1].ID, "gh:someone/packs/all")
	}
}

func TestTildeAndAbsoluteSpellingsOfOneLocalFolderAreTheSamePack(t *testing.T) {
	home := tempDir(t)
	writePack(t, filepath.Join(home, "packs", "core"), "core")
	writePack(t, filepath.Join(home, "packs", "all"), "all", "../core")

	packs := v(loadPacks([]string{"local:~/packs/core", "local:" + filepath.Join(home, "packs", "all")}, LoadPackOptions{HomeDir: home, PacksCacheDir: tempDir(t)}))
	equal(t, names(packs), []string{"core", "all"})
	equal(t, packs[0].ID, "local:~/packs/core")
}

func TestAnotherProfilesDirectPinIsLeftAloneWhenThisProfileReachesThePackAsANeighbour(t *testing.T) {
	paths := makeHome(t, []string{})
	coreDir := cacheDirFor(t, paths.PacksCacheDir, "gh:someone/packs/core")
	writePack(t, filepath.Join(coreDir, "core"), "core")
	coreCommit := commitHead(t, coreDir)
	allDir := cacheDirFor(t, paths.PacksCacheDir, "gh:someone/packs/all")
	writePack(t, filepath.Join(allDir, "core"), "core")
	write(t, filepath.Join(allDir, "core", "guidance", "newer.md"), "newer")
	writePack(t, filepath.Join(allDir, "all"), "all", "../core")
	commitAll(t, allDir)

	setProfiles(t, paths, nil, map[string]ProfileOverride{
		"a": {Packs: []string{"gh:someone/packs/core"}},
		"b": {Packs: []string{"gh:someone/packs/all"}},
	}, "a", "b")

	v(runSync(paths, inProfile("a")))
	v(runSync(paths, inProfile("b")))
	lock := v(loadLockfile(paths))
	locked, _ := lock.Packs.Get("gh:someone/packs/core")
	equal(t, locked.Commit, coreCommit)
}

func TestExclusionWrittenWithTildeAppliesToAPackIncludedByAbsolutePath(t *testing.T) {
	paths := makeHome(t, []string{})
	writePack(t, filepath.Join(paths.HomeDir, "packs", "core"), "core")
	writePack(t, filepath.Join(paths.HomeDir, "packs", "all"), "all", "../core")
	packs := v(loadPacks([]string{"local:~/packs/all"}, LoadPackOptions{HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Exclude: []string{"local:~/packs/core"}}))
	equal(t, names(packs), []string{"all"})
}

func TestProfileCanAddAPackWhoseUnavailableIncludeItExcludes(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "all"), "all", "../gone")
	all := "local:" + filepath.Join(root, "all")
	paths := makeHome(t, []string{})
	setProfiles(t, paths, nil, map[string]ProfileOverride{"b": {ExcludePacks: []string{"local:" + filepath.Join(root, "gone")}}}, "b")

	v(runAddPack(paths, all, ManageOptions{NoSync: true, Profile: "b"}))
	profile, _ := v(loadUserConfig(paths)).Profiles.Get("b")
	equal(t, profile.Packs, []string{all})
	_, err := runAddPack(paths, all, noSync)
	wantErr(t, err, "does not exist")
}

func TestExcludedPackIsNotBroughtBackByAPackThatIncludesIt(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "all"), "all", "../core")
	all, core := "local:"+filepath.Join(root, "all"), "local:"+filepath.Join(root, "core")
	paths := makeHome(t, []string{})
	setProfiles(t, paths, []string{core, all}, map[string]ProfileOverride{"b": {ExcludePacks: []string{core}}}, "b")

	report := v(runSync(paths, inProfile("b")))
	equal(t, ids(report.Packs), []string{all})
	equal(t, fileExists(filepath.Join(paths.HomeDir, ".agents", "guidance", "core.md")), false)
	equal(t, fileExists(filepath.Join(paths.HomeDir, ".agents", "guidance", "all.md")), true)
}

func TestPublishBlocksAnIncludeThatIsAFileThePackItselfOrNotAPack(t *testing.T) {
	repo := tempDir(t)
	must(t, os.Mkdir(filepath.Join(repo, "empty"), 0o755))
	write(t, filepath.Join(repo, "notes.md"), "notes")
	writePack(t, filepath.Join(repo, "go"), "go", "../notes.md", "./", "../empty")
	commitAll(t, repo)

	report, problems := publishIn(t, filepath.Join(repo, "go"))
	equal(t, report.FollowCommand, "")
	equal(t, len(report.Problems), 3, problems)
}

func TestPublishBlocksAFolderNameUnsafeInAShell(t *testing.T) {
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "team tools"), "team")
	commitAll(t, repo)

	report, problems := publishIn(t, filepath.Join(repo, "team tools"))
	equal(t, report.FollowCommand, "")
	hasText(t, problems, "letters, numbers")
}

func TestNewFromKeepsBuiltinIncludesAndNamesNeighboursToFollowSeparately(t *testing.T) {
	cacheDir := tempDir(t)
	cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core"), "core")
		writePack(t, filepath.Join(repo, "all"), "all", "../core", "builtin:cross-review")
	})
	source := v(loadPack("gh:someone/packs/all", loadOptions(t, cacheDir)))

	result := v(runNew("mine", tempDir(t), &source))
	// The neighbour lives in someone else's repository, so the copy cannot include it.
	equal(t, CompactJSON(jget(t, filepath.Join(result.Dir, "vibepack.json"), "includes")), `["builtin:cross-review"]`)
	equal(t, result.LeftOut, []string{"gh:someone/packs/core"})
	hasText(t, formatNewReport(result), "vibepack add gh:someone/packs/core")
}

func TestGithubPackFilesCannotBeLinksToElsewhere(t *testing.T) {
	outside := tempDir(t)
	write(t, filepath.Join(outside, "secret.md"), "secret")
	write(t, filepath.Join(outside, "skill", "SKILL.md"), "# s")

	cases := []func(pack string){
		func(pack string) {
			must(t, os.Symlink(filepath.Join(outside, "secret.md"), filepath.Join(pack, "rules.md")))
			write(t, filepath.Join(pack, "vibepack.json"), `{"name":"p","version":"1","rules":[{"file":"rules.md"}]}`)
		},
		func(pack string) {
			write(t, filepath.Join(pack, "vibepack.json"), `{"name":"p","version":"1","rules":[{"file":"../../../secret.md"}]}`)
		},
		func(pack string) {
			must(t, os.Symlink(filepath.Join(outside, "secret.md"), filepath.Join(pack, "guidance", "leak.md")))
		},
		func(pack string) {
			must(t, os.Mkdir(filepath.Join(pack, "skills"), 0o755))
			must(t, os.Symlink(filepath.Join(outside, "skill"), filepath.Join(pack, "skills", "leak")))
		},
		func(pack string) {
			must(t, os.MkdirAll(filepath.Join(pack, "skills", "leak"), 0o755))
			must(t, os.Symlink(filepath.Join(outside, "skill", "SKILL.md"), filepath.Join(pack, "skills", "leak", "SKILL.md")))
		},
	}
	for index, plant := range cases {
		cacheDir := tempDir(t)
		cachedGithubRepo(t, cacheDir, "p", func(repo string) {
			writePack(t, filepath.Join(repo, "p"), "p")
			plant(filepath.Join(repo, "p"))
		})
		_, err := loadPacks([]string{"gh:someone/packs/p"}, loadOptions(t, cacheDir))
		if err == nil {
			t.Fatalf("case %d loaded", index)
		}
		wantErr(t, err, "outside its repository")
	}
}

func TestNeighbourFolderNameCannotLookLikeAPinnedRef(t *testing.T) {
	cacheDir := tempDir(t)
	cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core@v1"), "core")
		writePack(t, filepath.Join(repo, "all"), "all", "../core@v1")
	})
	_, err := loadPacks([]string{"gh:someone/packs/all"}, loadOptions(t, cacheDir))
	wantErr(t, err, "letters, numbers")
}

func TestPublishBlocksNeighboursThatIncludeEachOther(t *testing.T) {
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "a"), "a", "../b")
	writePack(t, filepath.Join(repo, "b"), "b", "../a")
	commitAll(t, repo)
	report, problems := publishIn(t, filepath.Join(repo, "a"))
	equal(t, report.FollowCommand, "")
	hasText(t, problems, "loop")
}

func TestPublishAcceptsANestedPackThatIncludesThePackAtTheTop(t *testing.T) {
	repo := tempDir(t)
	writePack(t, repo, "top")
	writePack(t, filepath.Join(repo, "go"), "go", "../")
	commitAll(t, repo)
	report, _ := publishIn(t, filepath.Join(repo, "go"))
	equal(t, report.Problems, []string{})
	equal(t, report.FollowCommand, "vibepack add gh:someone/packs/go")
}

func TestNewFromAPackOnDiskStillLoadsWithItsIncludes(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "all"), "all", "../core")
	source := v(loadPack("local:"+filepath.Join(root, "all"), loadOptions(t, "")))

	result := v(runNew("mine", tempDir(t), &source))
	equal(t, names(v(loadPacks([]string{"local:" + result.Dir}, loadOptions(t, "")))), []string{"core", "mine"})
}

func TestGuidanceCannotNameADestinationOutsideTheGuidanceFolder(t *testing.T) {
	for _, relativePath := range []string{"../../.zshrc", "/etc/hosts", "a/../../b.md", `..\..\x.md`, ""} {
		dir := tempDir(t)
		write(t, filepath.Join(dir, "vibepack.json"),
			CompactJSON(PackManifest{Name: "p", Version: "1", Guidance: []ManifestGuidance{{RelativePath: relativePath, Content: "x"}}}))
		_, err := loadPacks([]string{"local:" + dir}, loadOptions(t, ""))
		if err == nil {
			t.Fatalf("guidance path %q was accepted", relativePath)
		}
		wantErr(t, err, "guidance")
	}
}

func TestGithubRefRefusesOwnerAndRepositoryNamesThatAreNotPlainNames(t *testing.T) {
	for _, ref := range []string{`gh:..\..\x/packs`, "gh:someone/..", "gh:some one/packs", `gh:someone/pa\cks`, "gh:someone/packs;x"} {
		_, err := parseGithubRef(ref)
		if err == nil {
			t.Fatalf("%q was accepted", ref)
		}
		wantErr(t, err, "Invalid GitHub pack reference")
	}
}

func TestOneCopyWhenAPackIsFollowedAtAPinnedRefAndIncludedByABundle(t *testing.T) {
	cacheDir := tempDir(t)
	pinnedDir := cacheDirFor(t, cacheDir, "gh:someone/packs/core@v1")
	writePack(t, filepath.Join(pinnedDir, "core"), "core")
	pinnedCommit := commitHead(t, pinnedDir)
	git(t, pinnedDir, "tag", "v1")
	cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core"), "core")
		write(t, filepath.Join(repo, "core", "guidance", "newer.md"), "newer")
		writePack(t, filepath.Join(repo, "all"), "all", "../core")
	})

	for _, order := range [][]string{
		{"gh:someone/packs/core@v1", "gh:someone/packs/all"},
		{"gh:someone/packs/all", "gh:someone/packs/core@v1"},
	} {
		packs := v(loadPacks(order, loadOptions(t, cacheDir)))
		equal(t, ids(packs), []string{"gh:someone/packs/core@v1", "gh:someone/packs/all"}, strings.Join(order, ","))
		equal(t, packs[0].Commit, pinnedCommit)
	}
}

func TestBrokenLinkInsideAGithubPackIsRefused(t *testing.T) {
	cacheDir := tempDir(t)
	cachedGithubRepo(t, cacheDir, "p", func(repo string) {
		writePack(t, filepath.Join(repo, "p"), "p")
		write(t, filepath.Join(repo, "p", "skills", "s", "SKILL.md"), "# s")
		must(t, os.Symlink("/nowhere/that/exists/yet", filepath.Join(repo, "p", "skills", "s", "later.md")))
	})
	_, err := loadPacks([]string{"gh:someone/packs/p"}, loadOptions(t, cacheDir))
	wantErr(t, err, "broken link")
}

func TestOnlyDirectlyFollowedPacksArePinned(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "core"), "core")
	writePack(t, filepath.Join(root, "all"), "all", "../core", "builtin:cross-review")
	all := "local:" + filepath.Join(root, "all")
	paths := makeHome(t, []string{})
	v(runAddPack(paths, all, noSync))
	v(runSync(paths, offline))
	equal(t, v(loadLockfile(paths)).Packs.Keys(), []string{all})
}

func TestBundleWithAnUnusableCopyCanBeAddedWhenAFollowedCopyTakesItsPlace(t *testing.T) {
	paths := makeHome(t, []string{})
	coreDir := cacheDirFor(t, paths.PacksCacheDir, "gh:someone/packs/core")
	writePack(t, filepath.Join(coreDir, "core"), "core")
	commitAll(t, coreDir)
	allDir := cacheDirFor(t, paths.PacksCacheDir, "gh:someone/packs/all")
	writePack(t, filepath.Join(allDir, "core"), "core", "../gone")
	writePack(t, filepath.Join(allDir, "all"), "all", "../core")
	commitAll(t, allDir)

	_, err := runAddPack(paths, "gh:someone/packs/all", noSync)
	wantErr(t, err, "not in the repository")
	v(runAddPack(paths, "gh:someone/packs/core", noSync))
	v(runAddPack(paths, "gh:someone/packs/all", noSync))
	equal(t, ids(v(runSync(paths, offline)).Packs), []string{"gh:someone/packs/core", "gh:someone/packs/all"})
}

func TestPublishBlocksANeighbourWhoseOwnIncludesAreBroken(t *testing.T) {
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "core"), "core", "../gone")
	writePack(t, filepath.Join(repo, "all"), "all", "../core")
	commitAll(t, repo)
	report, problems := publishIn(t, filepath.Join(repo, "all"))
	equal(t, report.FollowCommand, "")
	hasText(t, problems, "../gone")
}

func TestPublishBlocksAnIncludeOfAPackInAnotherRepository(t *testing.T) {
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "all"), "all", "gh:someone/other")
	commitAll(t, repo)
	report, problems := publishIn(t, filepath.Join(repo, "all"))
	equal(t, report.FollowCommand, "")
	hasText(t, problems, "gh:someone/other")
}

func TestTwoBundlesIncludingOneNeighbourFromDifferentVersionsAreRefused(t *testing.T) {
	cacheDir := tempDir(t)
	for _, bundle := range []string{"a", "b"} {
		cachedGithubRepo(t, cacheDir, bundle, func(repo string) {
			writePack(t, filepath.Join(repo, "core"), "core")
			write(t, filepath.Join(repo, "core", "guidance", bundle+".md"), bundle)
			writePack(t, filepath.Join(repo, bundle), bundle, "../core")
		})
	}
	_, err := loadPacks([]string{"gh:someone/packs/a", "gh:someone/packs/b"}, loadOptions(t, cacheDir))
	wantErr(t, err, `both include gh:someone/packs/core, but from different versions`)
	equal(t, ids(v(loadPacks([]string{"gh:someone/packs/a"}, loadOptions(t, cacheDir)))), []string{"gh:someone/packs/core", "gh:someone/packs/a"})
}

func TestFoldersDifferByCaseAndALinkToAPackInTheRepositoryIsThatPack(t *testing.T) {
	caseSensitive := !pathExists(strings.ToUpper(os.TempDir()))
	cacheDir := tempDir(t)
	cachedGithubRepo(t, cacheDir, "all", func(repo string) {
		writePack(t, filepath.Join(repo, "core"), "core")
		includes := []string{"../core", "../alias"}
		if caseSensitive {
			writePack(t, filepath.Join(repo, "Core"), "upper")
			includes = []string{"../core", "../Core", "../alias"}
		}
		must(t, os.Symlink("core", filepath.Join(repo, "alias")))
		writePack(t, filepath.Join(repo, "all"), "all", includes...)
	})
	want := []string{"core", "all"}
	if caseSensitive {
		want = []string{"core", "upper", "all"}
	}
	equal(t, names(v(loadPacks([]string{"gh:someone/packs/all"}, loadOptions(t, cacheDir)))), want)

	options := loadOptions(t, cacheDir)
	options.Exclude = []string{"gh:Someone/Packs/core"}
	if slices.Contains(names(v(loadPacks([]string{"gh:someone/packs/all"}, options))), "core") {
		t.Fatal("the excluded pack was loaded")
	}
}

func TestPublishBlocksANeighbourWhoseFilesLinkToTheAuthorsDisk(t *testing.T) {
	outside := tempDir(t)
	write(t, filepath.Join(outside, "SKILL.md"), "# s")
	repo := tempDir(t)
	writePack(t, filepath.Join(repo, "core"), "core")
	must(t, os.Mkdir(filepath.Join(repo, "core", "skills"), 0o755))
	must(t, os.Symlink(outside, filepath.Join(repo, "core", "skills", "mine")))
	writePack(t, filepath.Join(repo, "all"), "all", "../core")
	commitAll(t, repo)
	report, problems := publishIn(t, filepath.Join(repo, "all"))
	equal(t, report.FollowCommand, "")
	hasText(t, problems, "outside its repository")
}

func TestSharedPackCanBeAddedWhenTheActiveProfileExcludesOneNotAvailableHere(t *testing.T) {
	root := tempDir(t)
	writePack(t, filepath.Join(root, "here"), "here")
	here, missing := "local:"+filepath.Join(root, "here"), "local:"+filepath.Join(root, "workstation-only")
	paths := makeHome(t, []string{})
	setProfiles(t, paths, []string{missing}, map[string]ProfileOverride{"laptop": {ExcludePacks: []string{missing}}}, "laptop")
	v(runSync(paths, inProfile("laptop")))

	v(runAddPack(paths, here, noSync))
	equal(t, configPacks(t, paths), []string{missing, here})
}
