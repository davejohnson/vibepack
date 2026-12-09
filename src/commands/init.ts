import type { VibepackPaths } from "../paths.js";
import { createDefaultConfig, loadUserConfig, saveUserConfig } from "../config.js";
import { DEFAULT_BUILTIN_PACKS } from "../packs/builtins.js";
import { detectHarnesses } from "../harnesses/detect.js";
import { formatSyncReport, runSync } from "./sync.js";

export interface InitOptions {
  packs?: string[];
  remoteRepo?: string;
  force?: boolean;
  noSync?: boolean;
  dryRun?: boolean;
  offline?: boolean;
}

export async function runInit(paths: VibepackPaths, options?: InitOptions): Promise<string> {
  const existing = loadUserConfig(paths);
  if (existing && !options?.force) {
    return `Config already exists at ${paths.configFile}. Pass --force to overwrite, or run \`npx vibepack sync\`.`;
  }

  const detections = detectHarnesses(paths);
  const installed = detections.filter((d) => d.installed).map((d) => d.id);

  const packs =
    options?.packs && options.packs.length > 0 ? options.packs : [...DEFAULT_BUILTIN_PACKS];
  const config = createDefaultConfig(packs);
  if (options?.remoteRepo) {
    config.remote = { repo: options.remoteRepo };
  }

  if (!options?.dryRun) {
    saveUserConfig(paths, config);
  }

  const lines = [
    options?.dryRun
      ? `[dry-run] Would initialize vibepack config at ${paths.configFile}`
      : `Initialized vibepack config at ${paths.configFile}`,
    `Detected harnesses: ${installed.length > 0 ? installed.join(", ") : "(none yet)"}`,
    `Packs: ${config.packs.join(", ")}`
  ];

  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      offline: options?.offline,
      configOverride: options?.dryRun ? config : undefined
    });
    lines.push(formatSyncReport(report));
  }

  return lines.join("\n");
}
