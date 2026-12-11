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
export function loadPackFromDir(
  dirPath: string,
  sourceRef: string,
  repo?: { repoDir: string; commit?: string }
): LoadedPack {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Pack directory does not exist: ${absDir}`);
  }

  const manifestPath = path.join(absDir, "vibepack.json");
  const commit = repo ? repo.commit : getGitHeadCommit(absDir);
  const repoDir = repo?.repoDir;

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
      repoDir,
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

export interface GithubPackRef {
  owner: string;
  repo: string;
  /** Folder inside the repository that holds the pack, with forward slashes. */
  subpath?: string;
  gitRef?: string;
}

const GITHUB_REF_FORMAT = "gh:owner/repo[/path][@ref]";

export function parseGithubRef(ref: string): GithubPackRef {
  const stripped = ref.slice("gh:".length);
  const at = stripped.indexOf("@");
  const repoPart = at === -1 ? stripped : stripped.slice(0, at);
  const gitRef = at === -1 ? undefined : stripped.slice(at + 1) || undefined;
  const [owner, repo, ...rest] = repoPart.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub pack reference "${ref}". Expected format: ${GITHUB_REF_FORMAT}`);
  }
  if (rest.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(
      `Invalid GitHub pack reference "${ref}". The path must name a folder inside the repository. Expected format: ${GITHUB_REF_FORMAT}`
    );
  }
  return { owner, repo, subpath: rest.length ? rest.join("/") : undefined, gitRef };
}

export function formatGithubRef(parts: GithubPackRef): string {
  const subpath = parts.subpath ? `/${parts.subpath}` : "";
  const gitRef = parts.gitRef ? `@${parts.gitRef}` : "";
  return `gh:${parts.owner}/${parts.repo}${subpath}${gitRef}`;
}

/**
 * Clones or updates the repository behind a GitHub pack reference and returns
 * the top of that checkout. The pack itself may sit in a folder inside it.
 * Each pack folder gets its own checkout so that two packs from one
 * repository can be pinned to different commits.
 */
export function fetchGithubPackDir(
  sourceRef: string,
  packsCacheDir: string,
  options?: { refresh?: boolean; lockedCommit?: string }
): string {
  const { owner, repo, subpath, gitRef } = parseGithubRef(sourceRef);
  const cacheName = [owner, repo, ...(subpath ? subpath.split("/") : [])].join("__");
  const cacheDir = path.join(packsCacheDir, cacheName);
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

export interface LoadPackOptions {
  homeDir: string;
  packsCacheDir: string;
  lockfile?: Lockfile;
  refresh?: boolean;
}

function loadGithubPack(ghRef: string, options: LoadPackOptions): LoadedPack {
  const lockedCommit = options.lockfile?.packs[ghRef]?.commit;
  const repoDir = fetchGithubPackDir(ghRef, options.packsCacheDir, {
    refresh: options.refresh,
    lockedCommit
  });
  const { subpath } = parseGithubRef(ghRef);
  const packDir = subpath ? path.join(repoDir, ...subpath.split("/")) : repoDir;
  if (!fs.existsSync(packDir)) {
    throw new Error(`GitHub pack ${ghRef} has no folder "${subpath}" in its repository.`);
  }
  return loadPackFromDir(packDir, ghRef, { repoDir, commit: getGitHeadCommit(repoDir) });
}

export function loadPack(sourceRef: string, options: LoadPackOptions): LoadedPack {
  if (sourceRef.startsWith("builtin:")) {
    return loadBuiltinPack(sourceRef.slice("builtin:".length));
  }

  if (sourceRef.startsWith("local:")) {
    const rawPath = sourceRef.slice("local:".length);
    const expanded = expandTilde(rawPath, options.homeDir);
    return loadPackFromDir(expanded, sourceRef);
  }

  if (sourceRef.startsWith("gh:")) {
    return loadGithubPack(sourceRef, options);
  }

  // Treat bare existing filesystem paths as local packs for ergonomics
  const expanded = expandTilde(sourceRef, options.homeDir);
  if (fs.existsSync(expanded)) {
    return loadPackFromDir(expanded, `local:${sourceRef}`);
  }

  // Treat bare owner/repo as gh:owner/repo
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(@.+)?$/.test(sourceRef)) {
    return loadGithubPack(`gh:${sourceRef}`, options);
  }

  throw new Error(
    `Unrecognized pack source "${sourceRef}". Use builtin:<name>, local:<path>, or ${GITHUB_REF_FORMAT}.`
  );
}

function isRelativeInclude(entry: string): boolean {
  return entry.startsWith("./") || entry.startsWith("../");
}

/**
 * Loads one entry of a pack's `includes`. A relative entry names another pack
 * in the same repository and is read from the parent's own checkout, so the
 * two always come from the same commit.
 */
function loadInclude(parent: LoadedPack, entry: string, options: LoadPackOptions): LoadedPack {
  const where = `Pack ${parent.id} includes "${entry}"`;
  if (entry.startsWith("builtin:") || entry.startsWith("gh:")) {
    return loadPack(entry, options);
  }
  if (!isRelativeInclude(entry)) {
    throw new Error(
      `${where}, which is not allowed. Use builtin:<name>, ${GITHUB_REF_FORMAT}, or a path starting ./ or ../ to a pack in the same repository.`
    );
  }
  if (parent.source.startsWith("gh:") && parent.rootDir && parent.repoDir) {
    const parentRef = parseGithubRef(parent.source);
    const subpath = path.posix.normalize(path.posix.join(parentRef.subpath ?? "", entry)).replace(/\/$/, "");
    if (subpath === ".." || subpath.startsWith("../") || path.posix.isAbsolute(subpath)) {
      throw new Error(`${where}, which is outside its repository.`);
    }
    const ref = formatGithubRef({ ...parentRef, subpath: subpath === "." ? undefined : subpath });
    const dir = subpath === "." ? parent.repoDir : path.join(parent.repoDir, ...subpath.split("/"));
    if (!fs.existsSync(dir)) throw new Error(`${where}, but that folder is not in the repository.`);
    return loadPackFromDir(dir, ref, { repoDir: parent.repoDir, commit: parent.commit });
  }
  if (parent.source.startsWith("local:") && parent.rootDir) {
    const dir = path.resolve(parent.rootDir, entry);
    if (!fs.existsSync(dir)) throw new Error(`${where}, but ${dir} does not exist.`);
    return loadPackFromDir(dir, `local:${dir}`);
  }
  throw new Error(`${where}, but a relative path only works from a pack in a folder or repository.`);
}

/**
 * Loads the given packs together with everything they include, each pack
 * once. An included pack comes before the pack that includes it, so the
 * including pack's rules and settings are applied last.
 */
export function loadPacks(sourceRefs: string[], options: LoadPackOptions): LoadedPack[] {
  const loaded = new Map<string, LoadedPack>();
  const ordered: LoadedPack[] = [];

  const visit = (pack: LoadedPack, chain: string[]): void => {
    if (chain.includes(pack.id)) {
      throw new Error(`Packs include each other in a loop: ${[...chain, pack.id].join(" -> ")}`);
    }
    const existing = loaded.get(pack.id);
    if (existing) {
      // Asked for directly as well as included: it is no longer only an include.
      if (!pack.includedBy) delete existing.includedBy;
      return;
    }
    loaded.set(pack.id, pack);
    for (const entry of pack.manifest.includes ?? []) {
      const child = loadInclude(pack, entry, options);
      child.includedBy = pack.id;
      visit(child, [...chain, pack.id]);
    }
    ordered.push(pack);
  };

  for (const ref of sourceRefs) visit(loadPack(ref, options), []);
  return ordered;
}
