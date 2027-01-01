package app

import (
	"fmt"
	"io/fs"
	"path"
	"sort"
	"strings"
)

// bundledPacks holds the built-in packs: one folder per pack, in the same
// layout as any other pack. The binary embeds it; tests read it from disk.
var bundledPacks fs.FS

func SetBundledPacks(fsys fs.FS) { bundledPacks = fsys }

// builtinOrder is the order built-in packs are listed in.
var builtinOrder = []string{
	"working-agreements",
	"web-and-bugs",
	"cross-review",
	"product-design",
	"headless-browser",
	// Granular packs for people who want a minimal subset
	"safe-git-github",
	"code-search-verify",
}

var DefaultBuiltinPacks = []string{
	"builtin:working-agreements",
	"builtin:web-and-bugs",
	"builtin:cross-review",
	"builtin:product-design",
}

func readBuiltinManifest(name string) (PackManifest, error) {
	var manifest PackManifest
	raw, err := fs.ReadFile(bundledPacks, path.Join(name, "vibepack.json"))
	if err != nil {
		return manifest, err
	}
	err = jsonUnmarshal(raw, &manifest)
	return manifest, err
}

func listBuiltinPacks() []PackManifest {
	out := []PackManifest{}
	for _, name := range builtinOrder {
		manifest, err := readBuiltinManifest(name)
		if err != nil {
			panic(fmt.Sprintf("built-in pack %s is unreadable: %v", name, err))
		}
		out = append(out, manifest)
	}
	return out
}

func loadBuiltinPack(name string) (LoadedPack, error) {
	if !contains(builtinOrder, name) {
		return LoadedPack{}, fmt.Errorf(`Unknown built-in pack "%s". Available built-ins: %s`, name, strings.Join(builtinOrder, ", "))
	}
	manifest, err := readBuiltinManifest(name)
	if err != nil {
		return LoadedPack{}, err
	}
	sourcePack := "builtin:" + manifest.Name

	rules := []RuleFragment{}
	for idx, r := range manifest.Rules {
		content := r.Content
		if r.File != "" {
			raw, err := fs.ReadFile(bundledPacks, path.Join(name, r.File))
			if err != nil {
				return LoadedPack{}, err
			}
			content = strings.TrimSpace(string(raw))
		}
		id := r.ID
		if id == "" {
			id = fmt.Sprintf("%s-%d", manifest.Name, idx)
		}
		rules = append(rules, RuleFragment{ID: id, Content: content, Harnesses: r.Harnesses})
	}

	skills := []SkillEntry{}
	if entries, err := fs.ReadDir(bundledPacks, path.Join(name, "skills")); err == nil {
		for _, entry := range entries {
			skillDir := path.Join(name, "skills", entry.Name())
			if !entry.IsDir() {
				continue
			}
			if _, err := fs.Stat(bundledPacks, path.Join(skillDir, "SKILL.md")); err != nil {
				continue
			}
			sub, err := fs.Sub(bundledPacks, skillDir)
			if err != nil {
				return LoadedPack{}, err
			}
			skills = append(skills, SkillEntry{Name: entry.Name(), Bundled: sub, SourcePack: sourcePack})
		}
	}
	sort.SliceStable(skills, func(i, j int) bool { return localeLess(skills[i].Name, skills[j].Name) })

	guidance := []GuidanceEntry{}
	if entries, err := fs.ReadDir(bundledPacks, path.Join(name, "guidance")); err == nil {
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			raw, err := fs.ReadFile(bundledPacks, path.Join(name, "guidance", entry.Name()))
			if err != nil {
				return LoadedPack{}, err
			}
			guidance = append(guidance, GuidanceEntry{RelativePath: entry.Name(), Content: string(raw), HasContent: true, SourcePack: sourcePack})
		}
	}
	sort.SliceStable(guidance, func(i, j int) bool { return localeLess(guidance[i].RelativePath, guidance[j].RelativePath) })
	for _, g := range manifest.Guidance {
		guidance = append(guidance, GuidanceEntry{RelativePath: g.RelativePath, Content: g.Content, HasContent: true, SourcePack: sourcePack})
	}

	return LoadedPack{
		ID: sourcePack, Source: sourcePack, Manifest: manifest,
		Rules: rules, Skills: skills, Guidance: guidance,
		Mcps: orEmpty(manifest.Mcps), Guardrails: manifest.Guardrails, Prerequisites: orEmpty(manifest.Prerequisites),
	}, nil
}

func orEmpty[T any](items []T) []T {
	if items == nil {
		return []T{}
	}
	return items
}
