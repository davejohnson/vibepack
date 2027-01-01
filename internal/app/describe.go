package app

import (
	"fmt"
	"strings"
)

type PackContentLine struct {
	Label  string `json:"label"`
	Detail string `json:"detail"`
}

func plural(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

func joinList(items []string) string {
	if len(items) <= 1 {
		return strings.Join(items, "")
	}
	return strings.Join(items[:len(items)-1], ", ") + " and " + items[len(items)-1]
}

// describePackContents is the plain-language list of everything a pack puts
// on a machine. `vibepack publish` and the site both show it, so authors and
// followers read the same packing list.
func describePackContents(pack LoadedPack) []PackContentLine {
	lines := []PackContentLine{}
	add := func(label, detail string) { lines = append(lines, PackContentLine{label, detail}) }

	if len(pack.Manifest.Includes) > 0 {
		add("Includes", joinList(pack.Manifest.Includes))
	}
	if len(pack.Rules) > 0 {
		add("Rules", plural(len(pack.Rules), "set", "sets")+" of standing instructions")
	}
	if len(pack.Skills) > 0 {
		names := []string{}
		for _, s := range pack.Skills {
			names = append(names, s.Name)
		}
		add("Skills", joinList(names))
	}
	if len(pack.Guidance) > 0 {
		names := []string{}
		for _, g := range pack.Guidance {
			names = append(names, g.RelativePath)
		}
		add("Guidance", joinList(names))
	}
	if len(pack.Mcps) > 0 {
		names := []string{}
		for _, m := range pack.Mcps {
			what := m.Transport
			for _, candidate := range []string{m.Package, m.URL, m.Command} {
				if candidate != "" {
					what = candidate
					break
				}
			}
			names = append(names, fmt.Sprintf("%s (%s, version pinned)", m.Name, what))
		}
		add("MCP servers", joinList(names))
	}
	if g := pack.Guardrails; g != nil {
		parts := []string{}
		if g.Mode != "" {
			parts = append(parts, "turns on "+g.Mode+" mode")
		}
		if len(g.Deny) > 0 {
			parts = append(parts, "blocks "+plural(len(g.Deny), "command", "commands"))
		}
		if len(g.Ask) > 0 {
			parts = append(parts, "asks before "+plural(len(g.Ask), "destructive command", "destructive commands"))
		}
		if len(g.Allow) > 0 {
			parts = append(parts, "pre-approves "+plural(len(g.Allow), "routine command", "routine commands"))
		}
		if len(g.AllowMcp) > 0 {
			parts = append(parts, "pre-approves "+plural(len(g.AllowMcp), "MCP tool pattern", "MCP tool patterns"))
		}
		if len(parts) > 0 {
			add("Permissions", strings.Join(parts, "; "))
		}
	}
	if len(pack.Prerequisites) > 0 {
		names := []string{}
		for _, p := range pack.Prerequisites {
			if isTrue(p.Required) {
				names = append(names, p.Cmd)
			} else {
				names = append(names, p.Cmd+" (optional)")
			}
		}
		add("Needs", joinList(names))
	}
	return lines
}
