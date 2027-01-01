package app

import (
	"os"
	"path/filepath"
)

type AgyPaths struct {
	RootDir, ConfigDir, AgentsMd, SkillsDir, McpConfig, CliSettings string
}

type ClaudePaths struct {
	RootDir, ClaudeMd, SkillsDir, SettingsJSON, UserConfigJSON string
}

type CodexPaths struct {
	RootDir, AgentsMd, GuidanceDir, RulesDir, ManagedRulesFile, ConfigToml string
}

type Paths struct {
	HomeDir           string
	ConfigDir         string
	ConfigFile        string
	LockFile          string
	StateFile         string
	CacheDir          string
	PacksCacheDir     string
	CompiledDir       string
	BackupBaseDir     string
	SharedAgentsDir   string
	SharedGuidanceDir string
	SharedSkillsDir   string
	Agy               AgyPaths
	Claude            ClaudePaths
	Codex             CodexPaths
}

// ResolvePaths lays out every file vibepack manages under a home directory.
// An empty homeDir means the current user's.
func ResolvePaths(homeDir string) Paths {
	if homeDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			panic("cannot find the home directory: " + err.Error())
		}
		homeDir = home
	}
	j := filepath.Join
	configDir := j(homeDir, ".config", "vibepack")
	cacheDir := j(homeDir, ".cache", "vibepack")
	shared := j(homeDir, ".agents")
	return Paths{
		HomeDir:           homeDir,
		ConfigDir:         configDir,
		ConfigFile:        j(configDir, "config.json"),
		LockFile:          j(configDir, "vibepack.lock.json"),
		StateFile:         j(configDir, "state.json"),
		CacheDir:          cacheDir,
		PacksCacheDir:     j(cacheDir, "packs"),
		CompiledDir:       j(configDir, "compiled"),
		BackupBaseDir:     j(homeDir, ".vibepack-backups"),
		SharedAgentsDir:   shared,
		SharedGuidanceDir: j(shared, "guidance"),
		SharedSkillsDir:   j(shared, "skills"),
		Agy: AgyPaths{
			RootDir:     j(homeDir, ".gemini"),
			ConfigDir:   j(homeDir, ".gemini", "config"),
			AgentsMd:    j(homeDir, ".gemini", "config", "AGENTS.md"),
			SkillsDir:   j(homeDir, ".gemini", "config", "skills"),
			McpConfig:   j(homeDir, ".gemini", "config", "mcp_config.json"),
			CliSettings: j(homeDir, ".gemini", "antigravity-cli", "settings.json"),
		},
		Claude: ClaudePaths{
			RootDir:        j(homeDir, ".claude"),
			ClaudeMd:       j(homeDir, ".claude", "CLAUDE.md"),
			SkillsDir:      j(homeDir, ".claude", "skills"),
			SettingsJSON:   j(homeDir, ".claude", "settings.json"),
			UserConfigJSON: j(homeDir, ".claude.json"),
		},
		Codex: CodexPaths{
			RootDir:          j(homeDir, ".codex"),
			AgentsMd:         j(homeDir, ".codex", "AGENTS.md"),
			GuidanceDir:      j(homeDir, ".codex", "guidance"),
			RulesDir:         j(homeDir, ".codex", "rules"),
			ManagedRulesFile: j(homeDir, ".codex", "rules", "vibepack.rules"),
			ConfigToml:       j(homeDir, ".codex", "config.toml"),
		},
	}
}
