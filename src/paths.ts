import os from "node:os";
import path from "node:path";

export interface VibepackPaths {
  homeDir: string;
  configDir: string;
  configFile: string;
  lockFile: string;
  stateFile: string;
  cacheDir: string;
  packsCacheDir: string;
  compiledDir: string;
  backupBaseDir: string;
  sharedAgentsDir: string;
  sharedGuidanceDir: string;
  sharedSkillsDir: string;
  agy: {
    rootDir: string;
    configDir: string;
    agentsMd: string;
    skillsDir: string;
    mcpConfig: string;
    cliSettings: string;
  };
  claude: {
    rootDir: string;
    claudeMd: string;
    skillsDir: string;
    settingsJson: string;
    userConfigJson: string;
  };
  codex: {
    rootDir: string;
    agentsMd: string;
    guidanceDir: string;
    rulesDir: string;
    managedRulesFile: string;
    configToml: string;
  };
}

export function resolvePaths(homeDir: string = os.homedir()): VibepackPaths {
  const configDir = path.join(homeDir, ".config", "vibepack");
  const cacheDir = path.join(homeDir, ".cache", "vibepack");
  const sharedAgentsDir = path.join(homeDir, ".agents");

  return {
    homeDir,
    configDir,
    configFile: path.join(configDir, "config.json"),
    lockFile: path.join(configDir, "vibepack.lock.json"),
    stateFile: path.join(configDir, "state.json"),
    cacheDir,
    packsCacheDir: path.join(cacheDir, "packs"),
    compiledDir: path.join(configDir, "compiled"),
    backupBaseDir: path.join(homeDir, ".vibepack-backups"),
    sharedAgentsDir,
    sharedGuidanceDir: path.join(sharedAgentsDir, "guidance"),
    sharedSkillsDir: path.join(sharedAgentsDir, "skills"),
    agy: {
      rootDir: path.join(homeDir, ".gemini"),
      configDir: path.join(homeDir, ".gemini", "config"),
      agentsMd: path.join(homeDir, ".gemini", "config", "AGENTS.md"),
      skillsDir: path.join(homeDir, ".gemini", "config", "skills"),
      mcpConfig: path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      cliSettings: path.join(homeDir, ".gemini", "antigravity-cli", "settings.json")
    },
    claude: {
      rootDir: path.join(homeDir, ".claude"),
      claudeMd: path.join(homeDir, ".claude", "CLAUDE.md"),
      skillsDir: path.join(homeDir, ".claude", "skills"),
      settingsJson: path.join(homeDir, ".claude", "settings.json"),
      userConfigJson: path.join(homeDir, ".claude.json")
    },
    codex: {
      rootDir: path.join(homeDir, ".codex"),
      agentsMd: path.join(homeDir, ".codex", "AGENTS.md"),
      guidanceDir: path.join(homeDir, ".codex", "guidance"),
      rulesDir: path.join(homeDir, ".codex", "rules"),
      managedRulesFile: path.join(homeDir, ".codex", "rules", "vibepack.rules"),
      configToml: path.join(homeDir, ".codex", "config.toml")
    }
  };
}
