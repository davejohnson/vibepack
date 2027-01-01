package app

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

func collectSkills(skillsRoot, sourcePack string) []SkillEntry {
	skills := []SkillEntry{}
	entries, err := os.ReadDir(skillsRoot)
	if err != nil {
		return skills
	}
	for _, entry := range entries {
		if !entry.IsDir() && entry.Type()&os.ModeSymlink == 0 {
			continue
		}
		skillDir := filepath.Join(skillsRoot, entry.Name())
		if fileExists(filepath.Join(skillDir, "SKILL.md")) {
			skills = append(skills, SkillEntry{Name: entry.Name(), SourceDir: skillDir, SourcePack: sourcePack})
		}
	}
	sort.SliceStable(skills, func(i, j int) bool { return localeLess(skills[i].Name, skills[j].Name) })
	return skills
}

func collectGuidance(guidanceRoot, sourcePack, baseRel string) []GuidanceEntry {
	out := []GuidanceEntry{}
	entries, err := os.ReadDir(guidanceRoot)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		fullPath := filepath.Join(guidanceRoot, entry.Name())
		relPath := entry.Name()
		if baseRel != "" {
			relPath = filepath.Join(baseRel, entry.Name())
		}
		if entry.IsDir() {
			out = append(out, collectGuidance(fullPath, sourcePack, relPath)...)
		} else if entry.Type().IsRegular() {
			out = append(out, GuidanceEntry{RelativePath: relPath, SourcePath: fullPath, SourcePack: sourcePack})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return localeLess(out[i].RelativePath, out[j].RelativePath) })
	return out
}

var unsafeGuidanceChars = regexp.MustCompile(`[\\:\x00]`)

// safeGuidancePath checks a guidance name: the file is written under the guidance folder, so its name must not climb out of it.
func safeGuidancePath(relativePath, packName string) (string, error) {
	parts := strings.Split(relativePath, "/")
	ok := relativePath != ""
	for _, part := range parts {
		if part == "" || part == "." || part == ".." || unsafeGuidanceChars.MatchString(part) {
			ok = false
		}
	}
	if !ok {
		return "", fmt.Errorf(`Pack "%s" has guidance named %s. A guidance name is a plain path inside the guidance folder, such as topic/file.md.`, packName, jsQuote(relativePath))
	}
	return strings.Join(parts, "/"), nil
}

func getGitHeadCommit(repoDir string) string {
	if !fileExists(filepath.Join(repoDir, ".git")) {
		return ""
	}
	res := runCommand("git", []string{"-C", repoDir, "rev-parse", "HEAD"}, ExecOptions{})
	if !res.OK {
		return ""
	}
	return res.Stdout
}

func absPath(p string) string {
	abs, err := filepath.Abs(p)
	if err != nil {
		return filepath.Clean(p)
	}
	return abs
}

func realPath(p string) (string, error) { return filepath.EvalSymlinks(p) }

// RepoInfo says which repository checkout a pack is being read from.
type RepoInfo struct {
	RepoDir string
	Commit  string
}

// loadPackFromDir loads a directory as a pack: either an explicit
// vibepack.json manifest, or an auto-detected agent-setup layout
// (shared/AGENTS.md, shared/skills/, shared/guidance/).
func loadPackFromDir(dirPath, sourceRef string, repo *RepoInfo) (LoadedPack, error) {
	absDir := absPath(dirPath)
	if !fileExists(absDir) {
		return LoadedPack{}, fmt.Errorf("Pack directory does not exist: %s", absDir)
	}

	manifestPath := filepath.Join(absDir, "vibepack.json")
	commit, repoDir := "", ""
	if repo != nil {
		commit, repoDir = repo.Commit, repo.RepoDir
	} else {
		commit = getGitHeadCommit(absDir)
	}
	what := "Pack " + sourceRef
	guardFile := func(file string) error {
		if repoDir == "" {
			return nil
		}
		return assertPathInsideRepository(file, repoDir, what)
	}
	guardTree := func(dir string) error {
		if repoDir == "" {
			return nil
		}
		return assertTreeInsideRepository(dir, repoDir, what, map[string]bool{})
	}
	if err := guardFile(manifestPath); err != nil {
		return LoadedPack{}, err
	}

	if fileExists(manifestPath) {
		var manifest PackManifest
		if _, err := readJSONFile(manifestPath, &manifest); err != nil {
			return LoadedPack{}, err
		}
		if manifest.Name == "" {
			return LoadedPack{}, fmt.Errorf(`Invalid vibepack.json in %s: missing "name"`, absDir)
		}

		rules := []RuleFragment{}
		for idx, r := range manifest.Rules {
			content := r.Content
			if r.File != "" {
				rulePath := filepath.Join(absDir, r.File)
				if err := guardFile(rulePath); err != nil {
					return LoadedPack{}, err
				}
				raw, err := os.ReadFile(rulePath)
				if err != nil {
					return LoadedPack{}, fmt.Errorf(`Pack "%s" references missing rule file: %s`, manifest.Name, r.File)
				}
				content = strings.TrimSpace(string(raw))
			}
			if content != "" {
				id := r.ID
				if id == "" {
					id = fmt.Sprintf("%s-%d", manifest.Name, idx)
				}
				rules = append(rules, RuleFragment{ID: id, Content: content, Harnesses: r.Harnesses})
			}
		}

		skillsDir := filepath.Join(absDir, firstNonEmpty(manifest.SkillsDir, "skills"))
		guidanceDir := filepath.Join(absDir, firstNonEmpty(manifest.GuidanceDir, "guidance"))
		if err := guardTree(skillsDir); err != nil {
			return LoadedPack{}, err
		}
		if err := guardTree(guidanceDir); err != nil {
			return LoadedPack{}, err
		}
		guidance := collectGuidance(guidanceDir, sourceRef, "")
		for _, g := range manifest.Guidance {
			rel, err := safeGuidancePath(g.RelativePath, manifest.Name)
			if err != nil {
				return LoadedPack{}, err
			}
			guidance = append(guidance, GuidanceEntry{RelativePath: rel, Content: g.Content, HasContent: true, SourcePack: sourceRef})
		}

		return LoadedPack{
			ID: sourceRef, Source: sourceRef, Manifest: manifest, RootDir: absDir, RepoDir: repoDir, Commit: commit,
			Rules: rules, Skills: collectSkills(skillsDir, sourceRef), Guidance: guidance,
			Mcps: orEmpty(manifest.Mcps), Guardrails: manifest.Guardrails, Prerequisites: orEmpty(manifest.Prerequisites),
		}, nil
	}

	// No manifest: auto-detect an agent-setup or plain .agents layout.
	sharedDir := absDir
	if fileExists(filepath.Join(absDir, "shared")) {
		sharedDir = filepath.Join(absDir, "shared")
	}
	agentsMdPath := filepath.Join(sharedDir, "AGENTS.md")
	skillsDir := filepath.Join(sharedDir, "skills")
	guidanceDir := filepath.Join(sharedDir, "guidance")
	if err := guardFile(agentsMdPath); err != nil {
		return LoadedPack{}, err
	}
	if err := guardTree(skillsDir); err != nil {
		return LoadedPack{}, err
	}
	if err := guardTree(guidanceDir); err != nil {
		return LoadedPack{}, err
	}
	if !fileExists(agentsMdPath) && !fileExists(skillsDir) && !fileExists(guidanceDir) {
		return LoadedPack{}, fmt.Errorf("Directory %s has neither vibepack.json nor shared/AGENTS.md, skills/, or guidance/.", absDir)
	}

	name := filepath.Base(absDir)
	rules := []RuleFragment{}
	if raw, err := os.ReadFile(agentsMdPath); err == nil {
		rules = append(rules, RuleFragment{ID: name + "-agents-md", Content: strings.TrimSpace(string(raw))})
	}
	version := "local"
	if commit != "" {
		version = commit[:min(7, len(commit))]
	}
	return LoadedPack{
		ID: sourceRef, Source: sourceRef, RootDir: absDir, Commit: commit,
		Manifest: PackManifest{SchemaVersion: 1, Name: name, Version: version, Description: "Auto-loaded pack from " + sourceRef},
		Rules:    rules, Skills: collectSkills(skillsDir, sourceRef), Guidance: collectGuidance(guidanceDir, sourceRef, ""),
		Mcps: []McpSpec{}, Prerequisites: []PrerequisiteSpec{},
	}, nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

type GithubPackRef struct {
	Owner string
	Repo  string
	// Folder inside the repository that holds the pack, with forward slashes
	Subpath string
	GitRef  string
}

const githubRefFormat = "gh:owner/repo[/path][@ref]"

const safeFolderNameRule = "Folder names in a pack reference may only use letters, numbers, dots, hyphens and underscores, so the reference is safe to paste into a terminal."

var (
	safeFolderName  = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	githubOwnerName = regexp.MustCompile(`^[A-Za-z0-9-]+$`)
	bareOwnerRepo   = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(@.+)?$`)
)

// isSafeFolderName is true for a folder name that needs no quoting in a shell and cannot climb out of a repository.
func isSafeFolderName(segment string) bool {
	return safeFolderName.MatchString(segment) && segment != "." && segment != ".."
}

func parseGithubRef(ref string) (GithubPackRef, error) {
	stripped := strings.TrimPrefix(ref, "gh:")
	repoPart, gitRef, _ := strings.Cut(stripped, "@")
	segments := strings.Split(repoPart, "/")
	owner, repo, rest := segments[0], "", []string{}
	if len(segments) > 1 {
		repo, rest = segments[1], segments[2:]
	}
	if owner == "" || repo == "" || !githubOwnerName.MatchString(owner) || !isSafeFolderName(repo) {
		return GithubPackRef{}, fmt.Errorf(`Invalid GitHub pack reference "%s". Expected format: %s`, ref, githubRefFormat)
	}
	for _, segment := range rest {
		if segment == "" || segment == "." || segment == ".." {
			return GithubPackRef{}, fmt.Errorf(`Invalid GitHub pack reference "%s". The path must name a folder inside the repository. Expected format: %s`, ref, githubRefFormat)
		}
	}
	for _, segment := range rest {
		if !isSafeFolderName(segment) {
			return GithubPackRef{}, fmt.Errorf(`Invalid GitHub pack reference "%s". %s`, ref, safeFolderNameRule)
		}
	}
	return GithubPackRef{Owner: owner, Repo: repo, Subpath: strings.Join(rest, "/"), GitRef: gitRef}, nil
}

func formatGithubRef(parts GithubPackRef) string {
	out := "gh:" + parts.Owner + "/" + parts.Repo
	if parts.Subpath != "" {
		out += "/" + parts.Subpath
	}
	if parts.GitRef != "" {
		out += "@" + parts.GitRef
	}
	return out
}

// githubCacheName names the folder that holds the checkout for one GitHub
// pack reference. A pack at the top of its repository keeps the name it always
// had. A pack in a folder gets a checkout per folder and pinned ref, so two
// references never share (and switch) one working tree. `%` cannot occur in an
// owner, repository or folder name, which keeps the parts apart.
func githubCacheName(sourceRef string) (string, error) {
	ref, err := parseGithubRef(sourceRef)
	if err != nil {
		return "", err
	}
	name := ref.Owner + "__" + ref.Repo
	if ref.Subpath == "" {
		return name, nil
	}
	for _, part := range strings.Split(ref.Subpath, "/") {
		name += "%2F" + part
	}
	if ref.GitRef != "" {
		name += "%40" + strings.ReplaceAll(encodeURIComponent(ref.GitRef), ".", "%2E")
	}
	return name, nil
}

// fetchGithubPackDir clones or updates the repository behind a GitHub pack
// reference and returns the top of that checkout. The pack itself may sit in a
// folder inside it.
func fetchGithubPackDir(sourceRef, packsCacheDir string, refresh bool, lockedCommit string) (string, error) {
	ref, err := parseGithubRef(sourceRef)
	if err != nil {
		return "", err
	}
	cacheName, _ := githubCacheName(sourceRef)
	cacheDir := filepath.Join(packsCacheDir, cacheName)
	if err := ensureDir(packsCacheDir); err != nil {
		return "", err
	}
	git := func(args ...string) ExecResult { return runCommand("git", args, ExecOptions{}) }

	if !fileExists(filepath.Join(cacheDir, ".git")) {
		// Prefer SSH for people who use gh over ssh; fall back to HTTPS.
		res := git("clone", "--quiet", "git@github.com:"+ref.Owner+"/"+ref.Repo+".git", cacheDir)
		if !res.OK {
			res = git("clone", "--quiet", "https://github.com/"+ref.Owner+"/"+ref.Repo+".git", cacheDir)
		}
		if !res.OK {
			return "", fmt.Errorf("Failed to clone GitHub pack %s: %s", sourceRef, firstNonEmpty(res.Stderr, res.Stdout))
		}
	} else if refresh {
		if res := git("-C", cacheDir, "fetch", "--quiet", "--all", "--tags"); !res.OK {
			return "", fmt.Errorf("Failed to update GitHub pack %s: %s", sourceRef, res.Stderr)
		}
	}

	target := ref.GitRef
	if !refresh && lockedCommit != "" {
		target = lockedCommit
	}
	if target != "" {
		if res := git("-C", cacheDir, "checkout", "--quiet", target); !res.OK {
			return "", fmt.Errorf("Failed to checkout %s in %s: %s", target, sourceRef, res.Stderr)
		}
	} else if refresh {
		if res := git("-C", cacheDir, "pull", "--ff-only", "--quiet"); !res.OK {
			// A detached cache checkout cannot pull; move it to the remote's default branch instead.
			git("-C", cacheDir, "checkout", "--quiet", "origin/HEAD")
		}
	}
	return cacheDir, nil
}

type LoadPackOptions struct {
	HomeDir       string
	PacksCacheDir string
	Lockfile      *Lockfile
	Refresh       bool
	// Packs that an include must never bring in
	Exclude []string
}

func subpathDir(repoDir, subpath string) string {
	if subpath == "" {
		return repoDir
	}
	return filepath.Join(append([]string{repoDir}, strings.Split(subpath, "/")...)...)
}

func loadGithubPack(ghRef string, options LoadPackOptions) (LoadedPack, error) {
	lockedCommit := ""
	if options.Lockfile != nil {
		if locked, ok := options.Lockfile.Packs.Get(ghRef); ok {
			lockedCommit = locked.Commit
		}
	}
	repoDir, err := fetchGithubPackDir(ghRef, options.PacksCacheDir, options.Refresh, lockedCommit)
	if err != nil {
		return LoadedPack{}, err
	}
	ref, _ := parseGithubRef(ghRef)
	packDir := subpathDir(repoDir, ref.Subpath)
	if !fileExists(packDir) {
		return LoadedPack{}, fmt.Errorf(`GitHub pack %s has no folder "%s" in its repository.`, ghRef, ref.Subpath)
	}
	if err := assertInsideRepository(packDir, repoDir, "GitHub pack "+ghRef); err != nil {
		return LoadedPack{}, err
	}
	return loadPackFromDir(packDir, ghRef, &RepoInfo{RepoDir: repoDir, Commit: getGitHeadCommit(repoDir)})
}

// assertPathInsideRepository refuses a path that is not inside the repository
// once links are followed, so a pack from GitHub cannot pull in a file from
// elsewhere on the disk.
func assertPathInsideRepository(target, repoDir, what string) error {
	realRepo, err := realPath(repoDir)
	if err != nil {
		return err
	}
	var real string
	if fileExists(target) {
		if real, err = realPath(target); err != nil {
			return err
		}
	} else {
		rel, err := filepath.Rel(absPath(repoDir), absPath(target))
		if err != nil {
			return fmt.Errorf("%s points outside its repository.", what)
		}
		real = filepath.Join(realRepo, rel)
	}
	if real != realRepo && !strings.HasPrefix(real, realRepo+string(filepath.Separator)) {
		return fmt.Errorf("%s points outside its repository.", what)
	}
	return nil
}

func assertInsideRepository(dir, repoDir, what string) error {
	if err := assertPathInsideRepository(dir, repoDir, what); err != nil {
		return err
	}
	if !isDir(dir) {
		return fmt.Errorf("%s is not a folder.", what)
	}
	return nil
}

// assertTreeInsideRepository checks a folder and everything under it, following links to folders that stay inside the repository.
func assertTreeInsideRepository(dir, repoDir, what string, seen map[string]bool) error {
	if !fileExists(dir) {
		// fileExists follows links: a link whose target is missing could start pointing anywhere later.
		if isSymlink(dir) {
			return fmt.Errorf("%s contains a broken link (%s).", what, filepath.Base(dir))
		}
		return assertPathInsideRepository(dir, repoDir, what)
	}
	if err := assertPathInsideRepository(dir, repoDir, what); err != nil {
		return err
	}
	real, err := realPath(dir)
	if err != nil {
		return err
	}
	if seen[real] || !isDir(real) {
		return nil
	}
	seen[real] = true
	entries, err := os.ReadDir(real)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := assertTreeInsideRepository(filepath.Join(real, entry.Name()), repoDir, what, seen); err != nil {
			return err
		}
	}
	return nil
}

func loadPack(sourceRef string, options LoadPackOptions) (LoadedPack, error) {
	switch {
	case strings.HasPrefix(sourceRef, "builtin:"):
		return loadBuiltinPack(strings.TrimPrefix(sourceRef, "builtin:"))
	case strings.HasPrefix(sourceRef, "local:"):
		return loadPackFromDir(expandTilde(strings.TrimPrefix(sourceRef, "local:"), options.HomeDir), sourceRef, nil)
	case strings.HasPrefix(sourceRef, "gh:"):
		return loadGithubPack(sourceRef, options)
	}
	// A bare path that exists is a local pack.
	if expanded := expandTilde(sourceRef, options.HomeDir); fileExists(expanded) {
		return loadPackFromDir(expanded, "local:"+sourceRef, nil)
	}
	// A bare owner/repo is a GitHub pack.
	if bareOwnerRepo.MatchString(sourceRef) {
		return loadGithubPack("gh:"+sourceRef, options)
	}
	return LoadedPack{}, fmt.Errorf(`Unrecognized pack source "%s". Use builtin:<name>, local:<path>, or %s.`, sourceRef, githubRefFormat)
}

func isRelativeInclude(entry string) bool {
	return strings.HasPrefix(entry, "./") || strings.HasPrefix(entry, "../")
}

// includeTarget is one entry of a pack's `includes`, worked out without reading the pack yet.
type includeTarget struct {
	// The reference the included pack is known by
	id string
	// Identifies the pack for "is this the same pack?" checks
	key string
	// Commit the pack would be read at, when it comes from a repository checkout
	commit string
	load   func() (LoadedPack, error)
}

func realPathOrSelf(dir string) string {
	if real, err := realPath(dir); err == nil {
		return real
	}
	return absPath(dir)
}

// packKey treats two spellings of one local folder (`~/packs/core`, an absolute path, a link) as the same pack.
func packKey(pack LoadedPack) string {
	if strings.HasPrefix(pack.Source, "local:") && pack.RootDir != "" {
		return "local:" + realPathOrSelf(pack.RootDir)
	}
	if strings.HasPrefix(pack.Source, "gh:") {
		if key, err := githubKey(pack.Source, pack.RepoDir, pack.RootDir); err == nil {
			return key
		}
	}
	return pack.ID
}

// githubKey identifies one folder of one repository as one pack, whichever
// ref it was asked for at. GitHub ignores case in owner and repository names
// but not in folder names. When the checkout is at hand the folder is the real
// one, so a link to a pack inside the repository counts as that pack.
func githubKey(ref, repoDir, packDir string) (string, error) {
	parsed, err := parseGithubRef(ref)
	if err != nil {
		return "", err
	}
	folder := parsed.Subpath
	if repoDir != "" && packDir != "" && fileExists(packDir) {
		realRepo, errRepo := realPath(repoDir)
		realPack, errPack := realPath(packDir)
		if errRepo == nil && errPack == nil {
			if rel, err := filepath.Rel(realRepo, realPack); err == nil && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel) {
				folder = filepath.ToSlash(rel)
				if folder == "." {
					folder = ""
				}
			}
		}
	}
	key := "gh:" + strings.ToLower(parsed.Owner) + "/" + strings.ToLower(parsed.Repo)
	if folder != "" {
		key += "/" + folder
	}
	return key, nil
}

// resolveInclude works out which pack an `includes` entry names: the
// reference a follower would use for it. A relative entry names another pack
// in the same repository and is read from the parent's own checkout.
func resolveInclude(parent LoadedPack, entry string, options LoadPackOptions) (includeTarget, error) {
	where := fmt.Sprintf(`Pack %s includes "%s"`, parent.ID, entry)
	if strings.HasPrefix(entry, "builtin:") {
		return includeTarget{id: entry, key: entry, load: func() (LoadedPack, error) { return loadPack(entry, options) }}, nil
	}
	if strings.HasPrefix(entry, "local:") && strings.HasPrefix(parent.Source, "local:") {
		// Your own pack on your own disk may point at another folder; publish tells you followers cannot get it.
		dir := expandTilde(strings.TrimPrefix(entry, "local:"), options.HomeDir)
		return includeTarget{id: entry, key: "local:" + realPathOrSelf(dir), load: func() (LoadedPack, error) { return loadPackFromDir(dir, entry, nil) }}, nil
	}
	if !isRelativeInclude(entry) {
		return includeTarget{}, fmt.Errorf("%s, which is not allowed. A pack can include built-in packs (builtin:<name>) and packs in its own repository (a path starting ./ or ../). Anything else is added separately by the person following it.", where)
	}
	if strings.HasPrefix(parent.Source, "gh:") && parent.RootDir != "" && parent.RepoDir != "" {
		repoDir := parent.RepoDir
		parentRef, err := parseGithubRef(parent.Source)
		if err != nil {
			return includeTarget{}, err
		}
		subpath := path.Join(parentRef.Subpath, entry)
		if subpath == "" {
			subpath = "."
		}
		if subpath == ".." || strings.HasPrefix(subpath, "../") || path.IsAbs(subpath) {
			return includeTarget{}, fmt.Errorf("%s, which is outside its repository.", where)
		}
		if subpath != "." {
			for _, segment := range strings.Split(subpath, "/") {
				if !isSafeFolderName(segment) {
					return includeTarget{}, fmt.Errorf("%s. %s", where, safeFolderNameRule)
				}
			}
		}
		childRef := parentRef
		childRef.Subpath = subpath
		if subpath == "." {
			childRef.Subpath = ""
		}
		id := formatGithubRef(childRef)
		dir := subpathDir(repoDir, childRef.Subpath)
		key, _ := githubKey(id, repoDir, dir)
		commit := parent.Commit
		return includeTarget{id: id, key: key, commit: commit, load: func() (LoadedPack, error) {
			if !fileExists(dir) {
				return LoadedPack{}, fmt.Errorf("%s, but that folder is not in the repository.", where)
			}
			if err := assertInsideRepository(dir, repoDir, where); err != nil {
				return LoadedPack{}, err
			}
			return loadPackFromDir(dir, id, &RepoInfo{RepoDir: repoDir, Commit: commit})
		}}, nil
	}
	if strings.HasPrefix(parent.Source, "local:") && parent.RootDir != "" {
		dir := filepath.Join(parent.RootDir, entry)
		return includeTarget{id: "local:" + dir, key: "local:" + realPathOrSelf(dir), load: func() (LoadedPack, error) {
			if !fileExists(dir) {
				return LoadedPack{}, fmt.Errorf("%s, but %s does not exist.", where, dir)
			}
			return loadPackFromDir(dir, "local:"+dir, nil)
		}}, nil
	}
	return includeTarget{}, fmt.Errorf("%s, but a relative path only works from a pack in a folder or repository.", where)
}

// loadPacks loads the given packs together with everything they include, each
// pack once. An included pack comes before the pack that includes it, so the
// including pack's rules and settings are applied last.
//
// A pack that is asked for directly always wins over a copy reached through an
// include, whatever the order or pinned ref, so its own pin decides what is
// installed. Packs named in options.Exclude are never brought in by an
// include. Included packs are never pinned on their own: a neighbour shares
// the including pack's commit and a built-in ships with vibepack.
func loadPacks(sourceRefs []string, options LoadPackOptions) ([]LoadedPack, error) {
	exclude := map[string]bool{}
	for _, ref := range options.Exclude {
		exclude[ref] = true
		if strings.HasPrefix(ref, "gh:") {
			// An unusable reference excludes nothing.
			if key, err := githubKey(ref, "", ""); err == nil {
				exclude[key] = true
				cacheName, _ := githubCacheName(ref)
				repoDir := filepath.Join(options.PacksCacheDir, cacheName)
				if parsed, _ := parseGithubRef(ref); parsed.Subpath != "" {
					if key, err := githubKey(ref, repoDir, subpathDir(repoDir, parsed.Subpath)); err == nil {
						exclude[key] = true
					}
				}
			}
		}
		if strings.HasPrefix(ref, "local:") {
			exclude["local:"+realPathOrSelf(expandTilde(strings.TrimPrefix(ref, "local:"), options.HomeDir))] = true
		}
	}

	byKey := map[string]*LoadedPack{}
	direct := []*LoadedPack{}
	askedFor := map[string]string{}
	for _, ref := range sourceRefs {
		// Decide this before loading: loading a second version would switch the files the first was read from.
		if strings.HasPrefix(ref, "gh:") {
			parsed, err := parseGithubRef(ref)
			if err != nil {
				return nil, err
			}
			key, _ := githubKey(ref, "", "")
			if earlier, seen := askedFor[key]; seen {
				earlierRef, _ := parseGithubRef(earlier)
				if earlierRef.GitRef == parsed.GitRef {
					continue
				}
				return nil, fmt.Errorf("%s and %s are the same pack at two versions. Remove one of them: only one version of a pack can be installed.", earlier, ref)
			}
			askedFor[key] = ref
		}
		pack, err := loadPack(ref, options)
		if err != nil {
			return nil, err
		}
		key := packKey(pack)
		if byKey[key] != nil {
			continue
		}
		byKey[key] = &pack
		direct = append(direct, &pack)
	}

	type link struct{ key, id string }
	ordered := []LoadedPack{}
	orderedRefs := []*LoadedPack{}
	done := map[string]bool{}
	var visit func(pack *LoadedPack, chain []link) error
	visit = func(pack *LoadedPack, chain []link) error {
		key := packKey(*pack)
		for _, l := range chain {
			if l.key == key {
				ids := []string{}
				for _, c := range chain {
					ids = append(ids, c.id)
				}
				return fmt.Errorf("Packs include each other in a loop: %s", strings.Join(append(ids, pack.ID), " -> "))
			}
		}
		if done[key] {
			return nil
		}
		done[key] = true
		for _, entry := range pack.Manifest.Includes {
			target, err := resolveInclude(*pack, entry, options)
			if err != nil {
				return err
			}
			if exclude[target.id] || exclude[target.key] {
				continue
			}
			child := byKey[target.key]
			if child != nil && child.IncludedBy != "" && target.commit != "" && child.Commit != "" && child.Commit != target.commit {
				return fmt.Errorf("%s and %s both include %s, but from different versions (%s and %s). Follow %s directly to choose the one to install.",
					child.IncludedBy, pack.ID, target.id, child.Commit[:min(7, len(child.Commit))], target.commit[:min(7, len(target.commit))], target.id)
			}
			if child == nil {
				loaded, err := target.load()
				if err != nil {
					return err
				}
				loaded.IncludedBy = pack.ID
				child = &loaded
				byKey[target.key] = child
			}
			if err := visit(child, append(append([]link{}, chain...), link{key, pack.ID})); err != nil {
				return err
			}
		}
		orderedRefs = append(orderedRefs, pack)
		return nil
	}
	for _, pack := range direct {
		if err := visit(pack, nil); err != nil {
			return nil, err
		}
	}
	for _, pack := range orderedRefs {
		ordered = append(ordered, *pack)
	}
	return ordered, nil
}
