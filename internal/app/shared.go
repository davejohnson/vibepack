package app

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// syncHint is the fix every "out of date" message points at.
const syncHint = "run `vibepack sync`"

type SyncAction struct {
	Target string
	Action string // create, update, remove, backup or unchanged
	Detail string
}

type SyncOpts struct {
	HomeDir string
	Backup  *BackupTracker
	DryRun  bool
	Mode    os.FileMode
}

func syncSymlink(src, dst string, opts SyncOpts) ([]SyncAction, error) {
	if isSymlink(dst) {
		current, err := os.Readlink(dst)
		if err != nil {
			return nil, err
		}
		if current == src {
			return nil, nil
		}
		if !opts.DryRun {
			if err := os.Remove(dst); err != nil {
				return nil, err
			}
			if err := os.Symlink(src, dst); err != nil {
				return nil, err
			}
		}
		return []SyncAction{{dst, "update", fmt.Sprintf("relink %s -> %s (was %s)", dst, src, current)}}, nil
	}

	actions := []SyncAction{}
	if pathExists(dst) {
		backed, err := backupPath(dst, opts.HomeDir, opts.Backup, opts.DryRun)
		if err != nil {
			return nil, err
		}
		actions = append(actions, SyncAction{dst, "backup", fmt.Sprintf("backup %s -> %s", dst, backed)})
	}
	if !opts.DryRun {
		if err := ensureDir(filepath.Dir(dst)); err != nil {
			return nil, err
		}
		if err := os.Symlink(src, dst); err != nil {
			return nil, err
		}
	}
	return append(actions, SyncAction{dst, "create", fmt.Sprintf("link %s -> %s", dst, src)}), nil
}

func syncRegularFile(dst, content string, opts SyncOpts) ([]SyncAction, error) {
	newFileMode := opts.Mode
	if newFileMode == 0 {
		newFileMode = 0o644
	}
	if isSymlink(dst) {
		if !opts.DryRun {
			if err := os.Remove(dst); err != nil {
				return nil, err
			}
			if err := writeFileAtomic(dst, content, newFileMode); err != nil {
				return nil, err
			}
		}
		return []SyncAction{{dst, "update", fmt.Sprintf("replace symlink %s with regular file", dst)}}, nil
	}
	if existing, err := os.ReadFile(dst); err == nil {
		if string(existing) == content {
			return nil, nil
		}
		if !opts.DryRun {
			if err := writeFileAtomic(dst, content, opts.Mode); err != nil {
				return nil, err
			}
		}
		return []SyncAction{{dst, "update", "update " + dst}}, nil
	}
	if !opts.DryRun {
		if err := writeFileAtomic(dst, content, newFileMode); err != nil {
			return nil, err
		}
	}
	return []SyncAction{{dst, "create", "write " + dst}}, nil
}

func skillNames(skills []SkillEntry) []string {
	names := make([]string, len(skills))
	for i, s := range skills {
		names[i] = s.Name
	}
	return names
}

func syncSkillsDir(skills []SkillEntry, targetDir string, previouslyManaged []string, opts SyncOpts) ([]SyncAction, []string, error) {
	actions := []SyncAction{}
	if !opts.DryRun {
		if err := ensureDir(targetDir); err != nil {
			return nil, nil, err
		}
	}
	names := skillNames(skills)
	for _, skill := range skills {
		linked, err := syncSymlink(skill.SourceDir, filepath.Join(targetDir, skill.Name), opts)
		if err != nil {
			return nil, nil, err
		}
		actions = append(actions, linked...)
	}
	// Remove links for skills vibepack installed earlier and no longer ships.
	for _, oldName := range previouslyManaged {
		if contains(names, oldName) {
			continue
		}
		oldPath := filepath.Join(targetDir, oldName)
		if isSymlink(oldPath) {
			if !opts.DryRun {
				if err := os.Remove(oldPath); err != nil {
					return nil, nil, err
				}
			}
			actions = append(actions, SyncAction{oldPath, "remove", "remove obsolete skill link " + oldPath})
		}
	}
	return actions, names, nil
}

func copyFile(src, dst string, mode os.FileMode) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.WriteFile(dst, data, mode); err != nil {
		return err
	}
	if info, err := os.Stat(src); err == nil {
		_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
	}
	return nil
}

func copyTree(src, dst string, followLinks bool) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		if !followLinks {
			target, err := os.Readlink(src)
			if err != nil {
				return err
			}
			return os.Symlink(target, dst)
		}
		if info, err = os.Stat(src); err != nil {
			return err
		}
	}
	if !info.IsDir() {
		return copyFile(src, dst, info.Mode().Perm())
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := copyTree(filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name()), followLinks); err != nil {
			return err
		}
	}
	return nil
}

// copyBundledTree writes a skill that ships inside the binary to disk. Embedded
// files carry no permissions, so a script is recognised by its `#!` first line.
func copyBundledTree(src fs.FS, dst string) error {
	return fs.WalkDir(src, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(p))
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := fs.ReadFile(src, p)
		if err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if strings.HasPrefix(string(data), "#!") {
			mode = 0o755
		}
		return os.WriteFile(target, data, mode)
	})
}

// isDownloadedPack is true for a pack vibepack ships or downloads (built-in or
// from GitHub). Such a pack is installed from a copy taken when a sync
// succeeds: nothing installed points into a download, so fetching a newer
// version changes nothing until that version has loaded. A pack on your own
// disk stays linked, so your edits show up straight away.
func isDownloadedPack(sourcePack string) bool {
	return strings.HasPrefix(sourcePack, "builtin:") || strings.HasPrefix(sourcePack, "gh:")
}

func materializeBundledSkills(paths Paths, skills []SkillEntry, dryRun bool) ([]SkillEntry, error) {
	out := make([]SkillEntry, len(skills))
	for i, skill := range skills {
		if !isDownloadedPack(skill.SourcePack) {
			out[i] = skill
			continue
		}
		stableDir := filepath.Join(paths.CompiledDir, "skills", skill.Name)
		if !dryRun {
			if err := os.RemoveAll(stableDir); err != nil {
				return nil, err
			}
			if err := ensureDir(filepath.Dir(stableDir)); err != nil {
				return nil, err
			}
			var err error
			if skill.Bundled != nil {
				err = copyBundledTree(skill.Bundled, stableDir)
			} else {
				// Links inside a downloaded skill were checked to stay inside its repository; copy what they point at.
				err = copyTree(skill.SourceDir, stableDir, strings.HasPrefix(skill.SourcePack, "gh:"))
			}
			if err != nil {
				return nil, err
			}
		}
		skill.SourceDir = stableDir
		skill.Bundled = nil
		out[i] = skill
	}
	return out, nil
}

var pathSeparators = regexp.MustCompile(`[\\/]+`)

// guidanceTargetIsInside is true when writing or removing relativePath under
// the guidance folder stays inside that folder: the name does not climb out,
// and no folder on the way is a link to somewhere else. The file itself may be
// a link; it is replaced, never written through.
func guidanceTargetIsInside(guidanceDir, relativePath string) bool {
	if relativePath == "" || filepath.IsAbs(relativePath) {
		return false
	}
	parts := pathSeparators.Split(relativePath, -1)
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	dir := absPath(guidanceDir)
	if fileExists(guidanceDir) {
		real, err := realPath(guidanceDir)
		if err != nil {
			return false
		}
		dir = real
	}
	for _, part := range parts[:len(parts)-1] {
		dir = filepath.Join(dir, part)
		if !fileExists(dir) {
			return true
		}
		if real, err := realPath(dir); err != nil || real != dir {
			return false
		}
	}
	return true
}

type SharedSyncResult struct {
	Actions        []SyncAction
	SharedSkills   []string
	SharedGuidance []string
}

func syncSharedLayer(paths Paths, skills []SkillEntry, guidance []GuidanceEntry, prevSharedSkills, prevSharedGuidance []string, backup *BackupTracker, dryRun bool) (SharedSyncResult, error) {
	res := SharedSyncResult{Actions: []SyncAction{}}
	opts := SyncOpts{HomeDir: paths.HomeDir, Backup: backup, DryRun: dryRun}

	// A ~/.agents/guidance that is itself a link (left by agent-setup) is moved aside and replaced by a folder.
	hadLegacyGuidanceSymlink := isSymlink(paths.SharedGuidanceDir)
	if hadLegacyGuidanceSymlink {
		backed, err := backupPath(paths.SharedGuidanceDir, paths.HomeDir, backup, dryRun)
		if err != nil {
			return res, err
		}
		res.Actions = append(res.Actions, SyncAction{paths.SharedGuidanceDir, "backup", fmt.Sprintf("backup legacy guidance symlink %s -> %s", paths.SharedGuidanceDir, backed)})
	}
	if !dryRun {
		if err := ensureDir(paths.SharedGuidanceDir); err != nil {
			return res, err
		}
	}

	desired := []string{}
	for _, entry := range guidance {
		desired = append(desired, entry.RelativePath)
		dst := filepath.Join(paths.SharedGuidanceDir, entry.RelativePath)
		content, hasContent := "", false
		if entry.HasContent {
			content, hasContent = strings.TrimRightFunc(entry.Content, unicode.IsSpace)+"\n", true
		} else if entry.SourcePath != "" && isDownloadedPack(entry.SourcePack) {
			raw, err := os.ReadFile(entry.SourcePath)
			if err != nil {
				return res, err
			}
			content, hasContent = string(raw), true
		}
		if !guidanceTargetIsInside(paths.SharedGuidanceDir, entry.RelativePath) {
			return res, fmt.Errorf(`Guidance "%s" from %s would be written outside the guidance folder (%s). A folder on the way there is a link to somewhere else, or the name climbs out of the folder. Nothing was written.`, entry.RelativePath, entry.SourcePack, paths.SharedGuidanceDir)
		}

		if hadLegacyGuidanceSymlink && dryRun {
			detail := fmt.Sprintf("link %s -> %s", dst, entry.SourcePath)
			if hasContent {
				detail = "write " + dst
			}
			res.Actions = append(res.Actions, SyncAction{dst, "create", detail})
			continue
		}

		var actions []SyncAction
		var err error
		if hasContent {
			actions, err = syncRegularFile(dst, content, opts)
		} else if entry.SourcePath != "" {
			actions, err = syncSymlink(entry.SourcePath, dst, opts)
		}
		if err != nil {
			return res, err
		}
		res.Actions = append(res.Actions, actions...)
	}
	desired = dedupe(desired)

	for _, oldRel := range prevSharedGuidance {
		if contains(desired, oldRel) {
			continue
		}
		// A record written by an older version, or edited by hand, is not trusted to name a file to delete.
		if !guidanceTargetIsInside(paths.SharedGuidanceDir, oldRel) {
			continue
		}
		oldPath := filepath.Join(paths.SharedGuidanceDir, oldRel)
		if pathExists(oldPath) {
			if !dryRun {
				if err := os.Remove(oldPath); err != nil {
					return res, err
				}
			}
			res.Actions = append(res.Actions, SyncAction{oldPath, "remove", "remove obsolete guidance " + oldPath})
		}
	}

	skillActions, names, err := syncSkillsDir(skills, paths.SharedSkillsDir, prevSharedSkills, opts)
	if err != nil {
		return res, err
	}
	res.Actions = append(res.Actions, skillActions...)
	res.SharedSkills = names
	sort.Strings(desired)
	res.SharedGuidance = desired
	return res, nil
}

// readJSONObject reads a JSON file as an ordered object. A missing file is an empty object.
func readJSONObject(path string) (*OMap, error) {
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return NewOMap(), nil
	}
	if err != nil {
		return nil, err
	}
	parsed, err := ParseJSON(raw)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if obj, ok := parsed.(*OMap); ok {
		return obj, nil
	}
	return NewOMap(), nil
}

func copyOMap(src *OMap) *OMap {
	out := NewOMap()
	if src != nil {
		for _, k := range src.keys {
			out.Set(k, src.m[k])
		}
	}
	return out
}

type PermissionMergeInput struct {
	SettingsPath     string
	ModeField        string // "agentMode" or "permissions.defaultMode"
	DesiredMode      string
	UpgradeFromModes []string
	// Leave the mode field alone (the harness does not keep this mode in its settings file)
	SkipMode     bool
	DesiredAllow []string
	DesiredAsk   []string
	DesiredDeny  []string
	PrevState    *HarnessManagedState
	DryRun       bool
}

func mergeJSONPermissions(input PermissionMergeInput) ([]SyncAction, error) {
	doc, err := readJSONObject(input.SettingsPath)
	if err != nil {
		return nil, err
	}
	perms := copyOMap(doc.GetMap("permissions"))

	modeUpdated := false
	if !input.SkipMode {
		holder, field := perms, "defaultMode"
		if input.ModeField == "agentMode" {
			holder, field = doc, "agentMode"
		}
		cur := holder.GetString(field)
		if (cur == "" || contains(input.UpgradeFromModes, cur)) && cur != input.DesiredMode {
			holder.Set(field, input.DesiredMode)
			modeUpdated = true
		}
	}

	prev := HarnessManagedState{}
	if input.PrevState != nil {
		prev = *input.PrevState
	}
	added, removed := 0, 0
	lists := []struct {
		key     string
		desired []string
		prev    []string
	}{
		{"allow", input.DesiredAllow, prev.PermissionAllow},
		{"ask", input.DesiredAsk, prev.PermissionAsk},
		{"deny", input.DesiredDeny, prev.PermissionDeny},
	}
	for _, list := range lists {
		current, _ := perms.m[list.key].([]any)
		afterPrune := []any{}
		existing := map[string]bool{}
		for _, item := range current {
			s, isString := item.(string)
			if isString && contains(list.prev, s) && !contains(list.desired, s) {
				removed++
				continue
			}
			if isString {
				existing[s] = true
			}
			afterPrune = append(afterPrune, item)
		}
		for _, item := range list.desired {
			if !existing[item] {
				afterPrune = append(afterPrune, item)
				existing[item] = true
				added++
			}
		}
		if len(afterPrune) > 0 || perms.Has(list.key) {
			perms.Set(list.key, afterPrune)
		}
	}
	doc.Set("permissions", perms)

	existed := fileExists(input.SettingsPath)
	if !modeUpdated && added == 0 && removed == 0 && existed {
		return nil, nil
	}
	if !input.DryRun {
		if err := writeJSONAtomic(input.SettingsPath, doc, 0o600); err != nil {
			return nil, err
		}
	}
	parts := []string{}
	if modeUpdated {
		parts = append(parts, "mode="+input.DesiredMode)
	}
	if added > 0 {
		parts = append(parts, fmt.Sprintf("+%d rule(s)", added))
	}
	if removed > 0 {
		parts = append(parts, fmt.Sprintf("-%d obsolete rule(s)", removed))
	}
	summary := strings.Join(parts, ", ")
	if summary == "" {
		summary = "initialize"
	}
	action := "create"
	if existed {
		action = "update"
	}
	return []SyncAction{{input.SettingsPath, action, fmt.Sprintf("merge permissions in %s (%s)", input.SettingsPath, summary)}}, nil
}

type NamedServer struct {
	Name   string
	Config *OMap
}

func upsertJSONMcpServers(filePath string, desired []NamedServer, prevManagedNames []string, opts SyncOpts) ([]SyncAction, error) {
	actions := []SyncAction{}
	doc := NewOMap()
	if isSymlink(filePath) {
		// A link (left by agent-setup) is read, moved aside and replaced by a real file.
		if read, err := readJSONObject(filePath); err == nil {
			doc = read
		}
		backed, err := backupPath(filePath, opts.HomeDir, opts.Backup, opts.DryRun)
		if err != nil {
			return nil, err
		}
		actions = append(actions, SyncAction{filePath, "backup", fmt.Sprintf("replace symlink %s (backed up to %s)", filePath, backed)})
	} else {
		read, err := readJSONObject(filePath)
		if err != nil {
			return nil, err
		}
		doc = read
	}

	servers := copyOMap(doc.GetMap("mcpServers"))
	desiredNames := map[string]bool{}
	for _, d := range desired {
		desiredNames[d.Name] = true
	}
	added, updated, removed := []string{}, []string{}, []string{}
	for _, oldName := range prevManagedNames {
		if !desiredNames[oldName] && servers.Has(oldName) {
			servers.Delete(oldName)
			removed = append(removed, oldName)
		}
	}
	for _, d := range desired {
		prev, exists := servers.Get(d.Name)
		if !exists {
			servers.Set(d.Name, d.Config)
			added = append(added, d.Name)
		} else if CompactJSON(prev) != CompactJSON(d.Config) {
			servers.Set(d.Name, d.Config)
			updated = append(updated, d.Name)
		}
	}

	existed := fileExists(filePath)
	if len(added)+len(updated)+len(removed)+len(actions) == 0 {
		return actions, nil
	}
	doc.Set("mcpServers", servers)
	if !opts.DryRun {
		if err := writeJSONAtomic(filePath, doc, opts.Mode); err != nil {
			return nil, err
		}
	}
	summary := []string{}
	if len(added) > 0 {
		summary = append(summary, "+"+strings.Join(added, ","))
	}
	if len(updated) > 0 {
		summary = append(summary, "~"+strings.Join(updated, ","))
	}
	if len(removed) > 0 {
		summary = append(summary, "-"+strings.Join(removed, ","))
	}
	text := strings.Join(summary, " ")
	if text == "" {
		text = "rewrite"
	}
	action := "create"
	if existed {
		action = "update"
	}
	return append(actions, SyncAction{filePath, action, fmt.Sprintf("sync MCP servers in %s (%s)", filePath, text)}), nil
}

func stringsToAny(items []string) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = item
	}
	return out
}

func envToOMap(env Ordered[string]) *OMap {
	out := NewOMap()
	for _, k := range env.Keys() {
		v, _ := env.Get(k)
		out.Set(k, v)
	}
	return out
}
