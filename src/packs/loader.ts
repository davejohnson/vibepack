import fs from "node:fs";
import path from "node:path";
import type { GuidanceEntry, LoadedPack, Lockfile, PackManifest, RuleFragment, SkillEntry } from "../types.js";
import { ensureDir, expandTilde, readJsonFile } from "../utils/fs.js";
import { runCommand } from "../utils/exec.js";
import { loadBuiltinPack } from "./builtins.js";

function collectSkills(skillsRoot: string, sourcePack: string): SkillEntry[] {
  if (!fs.existsSync(skillsRoot)) return [];
  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
  const skills: SkillEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillDir = path.join(skillsRoot, entry.name);
    if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
      skills.push({
        name: entry.name,
        sourceDir: skillDir,
        sourcePack
      });
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

function collectGuidance(guidanceRoot: string, sourcePack: string, baseRel = ""): GuidanceEntry[] {
  if (!fs.existsSync(guidanceRoot)) return [];
  const entries = fs.readdirSync(guidanceRoot, { withFileTypes: true });
  const out: GuidanceEntry[] = [];
  for (const entry of entries) {
    const fullPath = path.join(guidanceRoot, entry.name);
    const relPath = baseRel ? path.join(baseRel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectGuidance(fullPath, sourcePack, relPath));
    } else if (entry.isFile()) {
      out.push({
        relativePath: relPath,
        sourcePath: fullPath,
        sourcePack
      });
    }
  }
  return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function getGitHeadCommit(repoDir: string): string | undefined {
  if (!fs.existsSync(path.join(repoDir, ".git"))) return undefined;
  const res = runCommand("git", ["-C", repoDir, "rev-parse", "HEAD"]);
  return res.ok ? res.stdout : undefined;
}

/**
 * Loads a directory as a pack.
 * Supports either an explicit `vibepack.json` manifest or auto-detection of an
 * `agent-setup` layout (`shared/AGENTS.md`, `shared/skills/`, `shared/guidance/`).
 */
export function loadPackFromDir(dirPath: string, sourceRef: string): LoadedPack {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Pack directory does not exist: ${absDir}`);
  }

  const manifestPath = path.join(absDir, "vibepack.json");
  const commit = getGitHeadCommit(absDir);

  if (fs.existsSync(manifestPath)) {
    const manifest = readJsonFile<PackManifest>(manifestPath);
    if (!manifest || !manifest.name) {
      throw new Error(`Invalid vibepack.json in ${absDir}: missing "name"`);
    }

    const rules: RuleFragment[] = [];
    for (const [idx, r] of (manifest.rules ?? []).entries()) {
      let content = r.content ?? "";
      if (r.file) {
        const rulePath = path.join(absDir, r.file);
        if (!fs.existsSync(rulePath)) {
          throw new Error(`Pack "${manifest.name}" references missing rule file: ${r.file}`);
        }
        content = fs.readFileSync(rulePath, "utf8").trim();
      }
      if (content) {
        rules.push({
          id: r.id ?? `${manifest.name}-${idx}`,
          content,
          harnesses: r.harnesses
        });
      }
    }

    const skills = manifest.skillsDir
      ? collectSkills(path.join(absDir, manifest.skillsDir), sourceRef)
      : collectSkills(path.join(absDir, "skills"), sourceRef);

    const guidance: GuidanceEntry[] = [
      ...(manifest.guidanceDir
        ? collectGuidance(path.join(absDir, manifest.guidanceDir), sourceRef)
        : collectGuidance(path.join(absDir, "guidance"), sourceRef)),
      ...(manifest.guidance ?? []).map((g) => ({
        relativePath: g.relativePath,
        content: g.content,
        sourcePack: sourceRef
      }))
    ];

    return {
      id: sourceRef,
      source: sourceRef,
      manifest,
      rootDir: absDir,
      commit,
      rules,
      skills,
      guidance,
      mcps: manifest.mcps ?? [],
      guardrails: manifest.guardrails,
      prerequisites: manifest.prerequisites ?? []
    };
  }

  // Fallback: auto-detect agent-setup or standard .agents layout
  const sharedDir = fs.existsSync(path.join(absDir, "shared")) ? path.join(absDir, "shared") : absDir;
  const agentsMdPath = path.join(sharedDir, "AGENTS.md");
  const skillsDir = path.join(sharedDir, "skills");
  const guidanceDir = path.join(sharedDir, "guidance");

  const hasAny =
    fs.existsSync(agentsMdPath) || fs.existsSync(skillsDir) || fs.existsSync(guidanceDir);
  if (!hasAny) {
    throw new Error(
      `Directory ${absDir} has neither vibepack.json nor shared/AGENTS.md, skills/, or guidance/.`
    );
  }

  const name = path.basename(absDir);
  const rules: RuleFragment[] = [];
  if (fs.existsSync(agentsMdPath)) {
    rules.push({
      id: `${name}-agents-md`,
      content: fs.readFileSync(agentsMdPath, "utf8").trim()
    });
  }

  const skills = collectSkills(skillsDir, sourceRef);
  const guidance = collectGuidance(guidanceDir, sourceRef);

  const manifest: PackManifest = {
    schemaVersion: 1,
    name,
    version: commit ? commit.slice(0, 7) : "local",
    description: `Auto-loaded pack from ${sourceRef}`
  };

  return {
    id: sourceRef,
    source: sourceRef,
    manifest,
    rootDir: absDir,
    commit,
    rules,
    skills,
    guidance,
    mcps: [],
    prerequisites: []
  };
}

function parseGithubRef(ref: string): { owner: string; repo: string; gitRef?: string } {
  const stripped = ref.slice("gh:".length);
  const [repoPart, gitRef] = stripped.split("@");
  const [owner, repo] = repoPart.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub pack reference "${ref}". Expected format: gh:owner/repo[@ref]`);
  }
  return { owner, repo, gitRef };
}

export function fetchGithubPackDir(
  sourceRef: string,
  packsCacheDir: string,
  options?: { refresh?: boolean; lockedCommit?: string }
): string {
  const { owner, repo, gitRef } = parseGithubRef(sourceRef);
  const cacheDir = path.join(packsCacheDir, `${owner}__${repo}`);
  ensureDir(packsCacheDir);

  if (!fs.existsSync(path.join(cacheDir, ".git"))) {
    // Prefer SSH when user uses gh/ssh, fall back to HTTPS
    const sshUrl = `git@github.com:${owner}/${repo}.git`;
    const httpsUrl = `https://github.com/${owner}/${repo}.git`;
    let cloneRes = runCommand("git", ["clone", "--quiet", sshUrl, cacheDir]);
    if (!cloneRes.ok) {
      cloneRes = runCommand("git", ["clone", "--quiet", httpsUrl, cacheDir]);
    }
    if (!cloneRes.ok) {
      throw new Error(`Failed to clone GitHub pack ${sourceRef}: ${cloneRes.stderr || cloneRes.stdout}`);
    }
  } else if (options?.refresh) {
    const fetchRes = runCommand("git", ["-C", cacheDir, "fetch", "--quiet", "--all", "--tags"]);
    if (!fetchRes.ok) {
      throw new Error(`Failed to update GitHub pack ${sourceRef}: ${fetchRes.stderr}`);
    }
  }

  const targetCommitOrRef = !options?.refresh && options?.lockedCommit ? options.lockedCommit : gitRef;
  if (targetCommitOrRef) {
    const checkoutRes = runCommand("git", ["-C", cacheDir, "checkout", "--quiet", targetCommitOrRef]);
    if (!checkoutRes.ok) {
      throw new Error(`Failed to checkout ${targetCommitOrRef} in ${sourceRef}: ${checkoutRes.stderr}`);
    }
  } else if (options?.refresh) {
    const pullRes = runCommand("git", ["-C", cacheDir, "pull", "--ff-only", "--quiet"]);
    if (!pullRes.ok) {
      // Fallback to origin/HEAD reset for detached cache checkouts
      runCommand("git", ["-C", cacheDir, "checkout", "--quiet", "origin/HEAD"]);
    }
  }

  return cacheDir;
}

export function loadPack(
  sourceRef: string,
  options: {
    homeDir: string;
    packsCacheDir: string;
    lockfile?: Lockfile;
    refresh?: boolean;
  }
): LoadedPack {
  if (sourceRef.startsWith("builtin:")) {
    return loadBuiltinPack(sourceRef.slice("builtin:".length));
  }

  if (sourceRef.startsWith("local:")) {
    const rawPath = sourceRef.slice("local:".length);
    const expanded = expandTilde(rawPath, options.homeDir);
    return loadPackFromDir(expanded, sourceRef);
  }

  if (sourceRef.startsWith("gh:")) {
    const lockedCommit = options.lockfile?.packs[sourceRef]?.commit;
    const dir = fetchGithubPackDir(sourceRef, options.packsCacheDir, {
      refresh: options.refresh,
      lockedCommit
    });
    return loadPackFromDir(dir, sourceRef);
  }

  // Treat bare existing filesystem paths as local packs for ergonomics
  const expanded = expandTilde(sourceRef, options.homeDir);
  if (fs.existsSync(expanded)) {
    return loadPackFromDir(expanded, `local:${sourceRef}`);
  }

  // Treat bare owner/repo as gh:owner/repo
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(@.+)?$/.test(sourceRef)) {
    const ghRef = `gh:${sourceRef}`;
    const lockedCommit = options.lockfile?.packs[ghRef]?.commit;
    const dir = fetchGithubPackDir(ghRef, options.packsCacheDir, {
      refresh: options.refresh,
      lockedCommit
    });
    return loadPackFromDir(dir, ghRef);
  }

  throw new Error(
    `Unrecognized pack source "${sourceRef}". Use builtin:<name>, local:<path>, or gh:<owner/repo>[@ref].`
  );
}
