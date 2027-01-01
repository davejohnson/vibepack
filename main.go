// Command vibepack installs portable agent setup (rules, skills, guidance, MCP
// servers and guardrails) into Antigravity, Claude Code and Codex.
package main

import (
	"embed"
	"io/fs"
	"os"

	"github.com/davejohnson/vibepack/internal/app"
)

//go:embed all:packs
var packs embed.FS

func main() {
	bundled, err := fs.Sub(packs, "packs")
	if err != nil {
		panic(err)
	}
	app.SetBundledPacks(bundled)
	os.Exit(app.Main(os.Args[1:], os.Stdout, os.Stderr))
}
