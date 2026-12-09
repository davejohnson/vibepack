import fs from "node:fs";
import type { VibepackPaths } from "../paths.js";
import { ALL_HARNESSES, type HarnessId } from "../types.js";
import { whichCommand } from "../utils/exec.js";

export interface HarnessDetection {
  id: HarnessId;
  installed: boolean;
  binaryPath: string | null;
  configDirExists: boolean;
}

export function detectHarnesses(
  paths: VibepackPaths,
  options?: { which?: (cmd: string) => string | null; filter?: HarnessId[] }
): HarnessDetection[] {
  const findBin = options?.which ?? ((cmd: string) => whichCommand(cmd));

  const map: Record<HarnessId, { bin: string; rootDir: string }> = {
    agy: { bin: "agy", rootDir: paths.agy.rootDir },
    claude: { bin: "claude", rootDir: paths.claude.rootDir },
    codex: { bin: "codex", rootDir: paths.codex.rootDir }
  };

  return ALL_HARNESSES.map((id) => {
    const info = map[id];
    const binaryPath = findBin(info.bin);
    const configDirExists = fs.existsSync(info.rootDir);
    const allowed = !options?.filter || options.filter.length === 0 || options.filter.includes(id);
    return {
      id,
      installed: allowed && (binaryPath !== null || configDirExists),
      binaryPath,
      configDirExists
    };
  });
}
