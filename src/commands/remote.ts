import fs from "node:fs";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import { loadLockfile, loadState, loadUserConfig, saveLockfile, saveState, saveUserConfig } from "../config.js";
import type { Lockfile, UserConfig } from "../types.js";
import type { FetchLike } from "../mcp/resolver.js";
import { listProfileNames, resolveActiveProfile, resolveEffectiveConfig } from "../profiles.js";
import { ensureDir, readJsonFile, writeJsonAtomic } from "../utils/fs.js";
import { runCommand } from "../utils/exec.js";
import { formatSyncReport, runSync } from "./sync.js";

function normalizeRepoSlug(raw: string): string {
  const cleaned = raw.startsWith("gh:") ? raw.slice("gh:".length) : raw;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) {
    throw new Error(`Invalid GitHub repository "${raw}". Expected format: owner/repo`);
  }
  return cleaned;
}

function getRemoteWorkDir(paths: VibepackPaths, repoSlug: string): string {
  return path.join(paths.cacheDir, "remote", repoSlug.replace("/", "__"));
}

function cloneOrFetchRemote(repoSlug: string, workDir: string, cloneUrlOverride?: string): void {
  ensureDir(path.dirname(workDir));
  if (!fs.existsSync(path.join(workDir, ".git"))) {
    let res;
    if (cloneUrlOverride) {
      res = runCommand("git", ["clone", "--quiet", cloneUrlOverride, workDir]);
    } else {
      const sshUrl = `git@github.com:${repoSlug}.git`;
      const httpsUrl = `https://github.com/${repoSlug}.git`;
      res = runCommand("git", ["clone", "--quiet", sshUrl, workDir]);
      if (!res.ok) {
        res = runCommand("git", ["clone", "--quiet", httpsUrl, workDir]);
      }
    }
    if (!res.ok) {
      throw new Error(
        `Could not clone ${repoSlug}. Make sure the repo exists and you have access (or create it with \`gh repo create ${repoSlug} --private\`).\n${res.stderr}`
      );
    }
  } else {
    const fetchRes = runCommand("git", ["-C", workDir, "fetch", "--quiet", "origin"]);
    if (!fetchRes.ok) {
      throw new Error(`Failed to fetch ${repoSlug}: ${fetchRes.stderr}`);
    }
    runCommand("git", ["-C", workDir, "pull", "--ff-only", "--quiet"]);
  }
}

export function runPush(
  paths: VibepackPaths,
  repoArg?: string,
  options?: { cloneUrlOverride?: string }
): string {
  const config = loadUserConfig(paths);
  if (!config) {
    throw new Error(`No vibepack config found at ${paths.configFile}. Run \`npx vibepack init\` first.`);
  }

  const repoSlug = normalizeRepoSlug(repoArg ?? config.remote?.repo ?? "");
  if (!config.remote || config.remote.repo !== repoSlug) {
    config.remote = { repo: repoSlug, branch: config.remote?.branch ?? "main" };
    saveUserConfig(paths, config);
  }

  const lock = loadLockfile(paths);
  const workDir = getRemoteWorkDir(paths, repoSlug);
  cloneOrFetchRemote(repoSlug, workDir, options?.cloneUrlOverride);

  writeJsonAtomic(path.join(workDir, "config.json"), config, 0o644);
  writeJsonAtomic(path.join(workDir, "vibepack.lock.json"), lock, 0o644);

  const status = runCommand("git", ["-C", workDir, "status", "--porcelain"]);
  if (!status.stdout) {
    return `Remote ${repoSlug} is already up to date.`;
  }

  const addRes = runCommand("git", ["-C", workDir, "add", "config.json", "vibepack.lock.json"]);
  if (!addRes.ok) throw new Error(`git add failed: ${addRes.stderr}`);

  const commitRes = runCommand("git", ["-C", workDir, "commit", "-m", "chore: sync vibepack config and lockfile"]);
  if (!commitRes.ok) throw new Error(`git commit failed: ${commitRes.stderr}`);

  const pushRes = runCommand("git", ["-C", workDir, "push"]);
  if (!pushRes.ok) throw new Error(`git push failed: ${pushRes.stderr}`);

  const profiles = listProfileNames(config);
  const profileNote = profiles.length > 0 ? ` (profiles: ${profiles.join(", ")})` : "";
  return `Pushed config.json${profileNote} and vibepack.lock.json to ${repoSlug}.`;
}

export async function runPull(
  paths: VibepackPaths,
  repoArg?: string,
  options?: {
    dryRun?: boolean;
    noSync?: boolean;
    profile?: string | null;
    cloneUrlOverride?: string;
    fetcher?: FetchLike;
    which?: (cmd: string) => string | null;
  }
): Promise<string> {
  const existing = loadUserConfig(paths);
  const prevState = loadState(paths);
  const repoSlug = normalizeRepoSlug(repoArg ?? existing?.remote?.repo ?? "");
  const workDir = getRemoteWorkDir(paths, repoSlug);
  cloneOrFetchRemote(repoSlug, workDir, options?.cloneUrlOverride);

  const remoteConfig = readJsonFile<UserConfig>(path.join(workDir, "config.json"));
  if (!remoteConfig) {
    throw new Error(`No config.json found in ${repoSlug}. Run \`npx vibepack push ${repoSlug}\` from your primary machine first.`);
  }
  const remoteLock = readJsonFile<Lockfile>(path.join(workDir, "vibepack.lock.json"));

  remoteConfig.remote = { repo: repoSlug, branch: remoteConfig.remote?.branch ?? "main" };

  // Validate requested or persisted active profile against the pulled config before writing anything locally
  const targetProfile = resolveActiveProfile(options?.profile, prevState.activeProfile);
  resolveEffectiveConfig(remoteConfig, targetProfile);

  if (!options?.dryRun) {
    saveUserConfig(paths, remoteConfig);
    if (remoteLock) {
      saveLockfile(paths, remoteLock);
    }
    if (options?.profile !== undefined) {
      const nextState = { ...prevState };
      if (targetProfile) {
        nextState.activeProfile = targetProfile;
      } else {
        delete nextState.activeProfile;
      }
      saveState(paths, nextState);
    }
  }

  const profileNote = targetProfile ? ` [profile: ${targetProfile}]` : "";
  const lines = [
    `${options?.dryRun ? "[dry-run] Would pull" : "Pulled"} vibepack config${remoteLock ? " + pinned lockfile" : ""} from ${repoSlug}${profileNote}.`
  ];
  if (!options?.noSync) {
    lines.push("");
    const report = await runSync(paths, {
      dryRun: options?.dryRun,
      profile: targetProfile ?? null,
      configOverride: options?.dryRun ? remoteConfig : undefined,
      fetcher: options?.fetcher,
      which: options?.which
    });
    lines.push(formatSyncReport(report));
  }
  return lines.join("\n");
}
