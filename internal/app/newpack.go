package app

import (
	"embed"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

//go:embed templates/*
var starterTemplates embed.FS

const (
	starterSkill      = "example-skill"
	starterGuidance   = "example.md"
	starterRuleMarker = "Replace this with your own standing instructions."
)

type NewPackResult struct {
	Dir string
	// Reference of the pack this one was copied from, when started with --from
	BasedOn        string
	Files          []string
	GitInitialized bool
	// Packs the original included from its own repository, which a copy cannot include
	LeftOut []string
}

type packFile struct {
	rel     string
	content string
}

func template(name string, replacements ...string) string {
	raw, err := starterTemplates.ReadFile("templates/" + name)
	if err != nil {
		panic(err)
	}
	return strings.NewReplacer(replacements...).Replace(string(raw))
}

func readme(name, basedOn string) string {
	note := ""
	if basedOn != "" {
		note = fmt.Sprintf("\nStarted as a copy of `%s`. Credit the original and check its licence before you publish.\n", basedOn)
	}
	return template("readme.md", "{{name}}", name, "{{basedOn}}\n", note)
}

func starterFiles(name string) []packFile {
	manifest := PackManifest{
		SchemaVersion: 1, Name: name, Version: "0.1.0", Description: "One line saying what this pack is for.",
		Rules: []ManifestRule{{ID: name, File: "rules.md"}},
	}
	return []packFile{
		{"vibepack.json", StringifyJSON(manifest) + "\n"},
		{"rules.md", template("rules.md", "{{name}}", name)},
		{"skills/" + starterSkill + "/SKILL.md", template("skill.md")},
		{"guidance/" + starterGuidance, template("guidance.md")},
		{"README.md", readme(name, "")},
	}
}

var (
	unsafeFileChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
	fileNameEdges   = regexp.MustCompile(`^[-.]+|-+$`)
	usablePackName  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)
)

func safeFileName(id string) string {
	return firstNonEmpty(fileNameEdges.ReplaceAllString(unsafeFileChars.ReplaceAllString(id, "-"), ""), "rules")
}

type skillCopy struct {
	name  string
	skill SkillEntry
}

// filesFromPack lays out an editable copy of an existing pack: its text as files, the rest in vibepack.json.
func filesFromPack(name string, source LoadedPack) (files []packFile, skills []skillCopy, leftOut []string, err error) {
	manifest := PackManifest{
		SchemaVersion: 1, Name: name, Version: "0.1.0",
		Description: firstNonEmpty(source.Manifest.Description, "One line saying what this pack is for."),
	}
	if len(source.Manifest.Tags) > 0 {
		manifest.Tags = source.Manifest.Tags
	}
	manifest.Compatibility = source.Manifest.Compatibility

	single := len(source.Rules) == 1
	used := map[string]bool{}
	for idx, rule := range source.Rules {
		file, id := "rules.md", name
		if !single {
			file, id = "rules/"+safeFileName(rule.ID)+".md", rule.ID
		}
		if used[file] {
			file = fmt.Sprintf("rules/%s-%d.md", safeFileName(rule.ID), idx)
		}
		used[file] = true
		files = append(files, packFile{file, strings.TrimSpace(rule.Content) + "\n"})
		manifest.Rules = append(manifest.Rules, ManifestRule{ID: id, File: file, Harnesses: rule.Harnesses})
	}
	for _, g := range source.Guidance {
		parts := []string{}
		for _, part := range pathSeparators.Split(g.RelativePath, -1) {
			if part != "" && part != "." && part != ".." {
				parts = append(parts, part)
			}
		}
		if len(parts) == 0 {
			continue
		}
		content := g.Content
		if g.SourcePath != "" {
			raw, err := os.ReadFile(g.SourcePath)
			if err != nil {
				return nil, nil, nil, err
			}
			content = string(raw)
		}
		files = append(files, packFile{"guidance/" + strings.Join(parts, "/"), content})
	}
	manifest.Mcps = nilIfEmpty(source.Mcps)
	manifest.Guardrails = source.Guardrails
	manifest.Prerequisites = nilIfEmpty(source.Prerequisites)

	// The copy lives somewhere else. It keeps built-in includes, and neighbours on this
	// disk by their full path. Neighbours in someone else's repository cannot be included
	// from outside it, so those are reported for the author to follow separately.
	home, _ := os.UserHomeDir()
	for _, entry := range source.Manifest.Includes {
		target, err := resolveInclude(source, entry, LoadPackOptions{HomeDir: home})
		if err != nil {
			return nil, nil, nil, err
		}
		if strings.HasPrefix(target.id, "gh:") {
			leftOut = append(leftOut, target.id)
		} else {
			manifest.Includes = append(manifest.Includes, target.id)
		}
	}

	files = append(files, packFile{"vibepack.json", StringifyJSON(manifest) + "\n"}, packFile{"README.md", readme(name, source.ID)})
	for _, s := range source.Skills {
		skills = append(skills, skillCopy{safeFileName(s.Name), s})
	}
	return files, skills, leftOut, nil
}

// runNew creates a starter pack in a new folder named after the pack, or a copy of `from`.
func runNew(name, cwd string, from *LoadedPack) (NewPackResult, error) {
	if !usablePackName.MatchString(name) {
		return NewPackResult{}, fmt.Errorf(`"%s" is not a usable pack name. Use lowercase letters, numbers and hyphens, for example my-pack.`, name)
	}
	if cwd == "" {
		cwd, _ = os.Getwd()
	}
	dir := filepath.Join(absPath(cwd), name)
	if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
		return NewPackResult{}, fmt.Errorf("%s already exists and is not empty. Choose another name or an empty folder.", dir)
	}

	result := NewPackResult{Dir: dir}
	files := starterFiles(name)
	var skills []skillCopy
	if from != nil {
		var err error
		if files, skills, result.LeftOut, err = filesFromPack(name, *from); err != nil {
			return NewPackResult{}, err
		}
		result.BasedOn = from.ID
	}
	for _, file := range files {
		full := filepath.Join(dir, filepath.FromSlash(file.rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return NewPackResult{}, err
		}
		if err := os.WriteFile(full, []byte(file.content), 0o644); err != nil {
			return NewPackResult{}, err
		}
		result.Files = append(result.Files, file.rel)
	}
	for _, s := range skills {
		target := filepath.Join(dir, "skills", s.name)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return NewPackResult{}, err
		}
		var err error
		if s.skill.Bundled != nil {
			err = copyBundledTree(s.skill.Bundled, target)
		} else {
			err = copyTree(s.skill.SourceDir, target, false)
		}
		if err != nil {
			return NewPackResult{}, err
		}
		result.Files = append(result.Files, "skills/"+s.name+"/SKILL.md")
	}
	sort.Strings(result.Files)
	result.GitInitialized = runCommand("git", []string{"init", "--quiet", dir}, ExecOptions{}).OK
	return result, nil
}

func formatNewReport(result NewPackResult) string {
	what := func(file string) string {
		switch {
		case file == "README.md":
			return "explains the parts of a pack, with examples"
		case file == "vibepack.json":
			return "the pack's name, version and description, plus MCP servers and permissions"
		case strings.HasPrefix(file, "skills/"):
			return "instructions for one kind of task, loaded when it matches"
		case strings.HasPrefix(file, "guidance/"):
			return "longer notes agents read when a rule points to them"
		}
		return "instructions agents read every session"
	}
	width := 0
	for _, file := range result.Files {
		width = max(width, len(file))
	}
	lines := []string{"Created " + result.Dir}
	next := "Edit or delete the examples, then:"
	if result.BasedOn != "" {
		lines = []string{fmt.Sprintf("Created %s as a copy of %s", result.Dir, result.BasedOn)}
		next = "It is yours to change. Credit the original and check its licence before you publish. Then:"
	}
	lines = append(lines, "")
	for _, file := range result.Files {
		lines = append(lines, fmt.Sprintf("  %-*s  %s", width, file, what(file)))
	}
	lines = append(lines, "", next,
		"  cd "+filepath.Base(result.Dir),
		"  vibepack add .     (try it on your own machine)",
		"  vibepack publish   (check it and get the line people use to follow it)")
	if len(result.LeftOut) > 0 {
		lines = append(lines, "", "The original also included packs from its own repository. A copy cannot include those, so follow them separately:")
		for _, ref := range result.LeftOut {
			lines = append(lines, "  vibepack add "+ref)
		}
	}
	if !result.GitInitialized {
		lines = append(lines, "", "git was not available, so the folder is not a repository yet.")
	}
	return strings.Join(lines, "\n")
}
