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

/** A guidance file is written under the guidance folder, so its name must not climb out of it. */
function safeGuidancePath(relativePath: unknown, packName: string): string {
  const parts = typeof relativePath === "string" ? relativePath.split("/") : [];
  const ok =
    parts.length > 0 &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && !/[\\:\0]/.test(part));
  if (!ok) {
    throw new Error(
      `Pack "${packName}" has guidance named ${JSON.stringify(relativePath)}. A guidance name is a plain path inside the guidance folder, such as topic/file.md.`
    );
  }
  return parts.join("/");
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
  const what = `Pack ${sourceRef}`;
  const guardFile = (file: string): void => {
    if (repoDir) assertPathInsideRepository(file, repoDir, what);
  };
  const guardTree = (dir: string): void => {
    if (repoDir) assertTreeInsideRepository(dir, repoDir, what);
  };
  guardFile(path.join(absDir, "vibepack.json"));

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
        guardFile(rulePath);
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

    guardTree(path.join(absDir, manifest.skillsDir ?? "skills"));
    guardTree(path.join(absDir, manifest.guidanceDir ?? "guidance"));
    const skills = manifest.skillsDir
      ? collectSkills(path.join(absDir, manifest.skillsDir), sourceRef)
      : collectSkills(path.join(absDir, "skills"), sourceRef);

    const guidance: GuidanceEntry[] = [
      ...(manifest.guidanceDir
        ? collectGuidance(path.join(absDir, manifest.guidanceDir), sourceRef)
        : collectGuidance(path.join(absDir, "guidance"), sourceRef)),
      ...(manifest.guidance ?? []).map((g) => ({
        relativePath: safeGuidancePath(g.relativePath, manifest.name),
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

  guardFile(agentsMdPath);
  guardTree(skillsDir);
  guardTree(guidanceDir);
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

export const SAFE_FOLDER_NAME_RULE =
  "Folder names in a pack reference may only use letters, numbers, dots, hyphens and underscores, so the reference is safe to paste into a terminal.";

/** True for a folder name that needs no quoting in a shell and cannot climb out of a repository. */
export function isSafeFolderName(segment: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..";
}

export function parseGithubRef(ref: string): GithubPackRef {
  const stripped = ref.slice("gh:".length);
  const at = stripped.indexOf("@");
  const repoPart = at === -1 ? stripped : stripped.slice(0, at);
  const gitRef = at === -1 ? undefined : stripped.slice(at + 1) || undefined;
  const [owner, repo, ...rest] = repoPart.split("/");
  if (!owner || !repo || !/^[A-Za-z0-9-]+$/.test(owner) || !isSafeFolderName(repo)) {
    throw new Error(`Invalid GitHub pack reference "${ref}". Expected format: ${GITHUB_REF_FORMAT}`);
  }
  if (rest.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(
      `Invalid GitHub pack reference "${ref}". The path must name a folder inside the repository. Expected format: ${GITHUB_REF_FORMAT}`
    );
  }
  if (!rest.every(isSafeFolderName)) {
    throw new Error(`Invalid GitHub pack reference "${ref}". ${SAFE_FOLDER_NAME_RULE}`);
  }
  return { owner, repo, subpath: rest.length ? rest.join("/") : undefined, gitRef };
}

export function formatGithubRef(parts: GithubPackRef): string {
  const subpath = parts.subpath ? `/${parts.subpath}` : "";
  const gitRef = parts.gitRef ? `@${parts.gitRef}` : "";
  return `gh:${parts.owner}/${parts.repo}${subpath}${gitRef}`;
}

/**
 * Name of the folder that holds the checkout for one GitHub pack reference.
 * A pack at the top of its repository keeps the name it always had. A pack
 * in a folder gets a checkout per folder and pinned ref, so two references
 * never share (and switch) one working tree. `%` cannot occur in an owner,
 * repository or folder name, which keeps the parts apart.
 */
export function githubCacheName(sourceRef: string): string {
  const { owner, repo, subpath, gitRef } = parseGithubRef(sourceRef);
  if (!subpath) return `${owner}__${repo}`;
  const folder = subpath.split("/").map((part) => `%2F${part}`).join("");
  const pinned = gitRef ? `%40${encodeURIComponent(gitRef).replace(/\./g, "%2E")}` : "";
  return `${owner}__${repo}${folder}${pinned}`;
}

/**
 * Clones or updates the repository behind a GitHub pack reference and returns
 * the top of that checkout. The pack itself may sit in a folder inside it.
 */
export function fetchGithubPackDir(
  sourceRef: string,
  packsCacheDir: string,
  options?: { refresh?: boolean; lockedCommit?: string }
): string {
  const { owner, repo, gitRef } = parseGithubRef(sourceRef);
  const cacheDir = path.join(packsCacheDir, githubCacheName(sourceRef));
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
  assertInsideRepository(packDir, repoDir, `GitHub pack ${ghRef}`);
  return loadPackFromDir(packDir, ghRef, { repoDir, commit: getGitHeadCommit(repoDir) });
}

/**
 * Refuses a path that is not inside the repository once links are followed,
 * so a pack from GitHub cannot pull in a file from elsewhere on the disk.
 */
function assertPathInsideRepository(target: string, repoDir: string, what: string): void {
  const realRepo = fs.realpathSync(repoDir);
  const real = fs.existsSync(target)
    ? fs.realpathSync(target)
    : path.resolve(realRepo, path.relative(path.resolve(repoDir), path.resolve(target)));
  if (real !== realRepo && !real.startsWith(realRepo + path.sep)) {
    throw new Error(`${what} points outside its repository.`);
  }
}

function assertInsideRepository(dir: string, repoDir: string, what: string): void {
  assertPathInsideRepository(dir, repoDir, what);
  if (!fs.statSync(dir).isDirectory()) {
    throw new Error(`${what} is not a folder.`);
  }
}

/** Checks a folder and everything under it, following links to folders that stay inside the repository. */
function assertTreeInsideRepository(dir: string, repoDir: string, what: string, seen = new Set<string>()): void {
  if (!fs.existsSync(dir)) {
    // existsSync follows links: a link whose target is missing could start pointing anywhere later.
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`${what} contains a broken link (${path.basename(dir)}).`);
    }
    assertPathInsideRepository(dir, repoDir, what);
    return;
  }
  assertPathInsideRepository(dir, repoDir, what);
  const real = fs.realpathSync(dir);
  if (seen.has(real) || !fs.statSync(real).isDirectory()) return;
  seen.add(real);
  for (const entry of fs.readdirSync(real)) {
    assertTreeInsideRepository(path.join(real, entry), repoDir, what, seen);
  }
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

/** One entry of a pack's `includes`, worked out without reading the pack yet. */
interface IncludeTarget {
  /** The reference the included pack is known by. */
  id: string;
  /** Identifies the pack for "is this the same pack?" checks. */
  key: string;
  /** Commit the pack would be read at, when it comes from a repository checkout. */
  commit?: string;
  load(): LoadedPack;
}

function realPathOrSelf(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** Two spellings of one local folder (`~/packs/core`, an absolute path, a link) are the same pack. */
function packKey(pack: LoadedPack): string {
  if (pack.source.startsWith("local:") && pack.rootDir) return `local:${realPathOrSelf(pack.rootDir)}`;
  if (pack.source.startsWith("gh:")) return githubKey(pack.source, pack.repoDir, pack.rootDir);
  return pack.id;
}

/**
 * One folder of one repository is one pack, whichever ref it was asked for at.
 * GitHub ignores case in owner and repository names but not in folder names.
 * When the checkout is at hand the folder is the real one, so a link to a
 * pack inside the repository counts as that pack.
 */
function githubKey(ref: string, repoDir?: string, packDir?: string): string {
  const { owner, repo, subpath } = parseGithubRef(ref);
  let folder = subpath ?? "";
  if (repoDir && packDir && fs.existsSync(packDir)) {
    const real = path.relative(fs.realpathSync(repoDir), fs.realpathSync(packDir));
    if (!real.startsWith("..") && !path.isAbsolute(real)) folder = real.split(path.sep).join("/");
  }
  return `gh:${owner.toLowerCase()}/${repo.toLowerCase()}${folder ? `/${folder}` : ""}`;
}

/**
 * Works out which pack an `includes` entry names: the reference a follower
 * would use for it. A relative entry names another pack in the same
 * repository and is read from the parent's own checkout.
 */
export function resolveInclude(parent: LoadedPack, entry: string, options: LoadPackOptions): IncludeTarget {
  const where = `Pack ${parent.id} includes "${entry}"`;
  if (entry.startsWith("builtin:")) {
    return { id: entry, key: entry, load: () => loadPack(entry, options) };
  }
  if (entry.startsWith("local:") && parent.source.startsWith("local:")) {
    // Your own pack on your own disk may point at another folder; publish tells you followers cannot get it.
    const dir = expandTilde(entry.slice("local:".length), options.homeDir);
    return { id: entry, key: `local:${realPathOrSelf(dir)}`, load: () => loadPackFromDir(dir, entry) };
  }
  if (!isRelativeInclude(entry)) {
    throw new Error(
      `${where}, which is not allowed. A pack can include built-in packs (builtin:<name>) and packs in its own repository (a path starting ./ or ../). Anything else is added separately by the person following it.`
    );
  }
  if (parent.source.startsWith("gh:") && parent.rootDir && parent.repoDir) {
    const repoDir = parent.repoDir;
    const parentRef = parseGithubRef(parent.source);
    const subpath = path.posix.normalize(path.posix.join(parentRef.subpath ?? "", entry)).replace(/\/$/, "");
    if (subpath === ".." || subpath.startsWith("../") || path.posix.isAbsolute(subpath)) {
      throw new Error(`${where}, which is outside its repository.`);
    }
    if (subpath !== "." && !subpath.split("/").every(isSafeFolderName)) {
      throw new Error(`${where}. ${SAFE_FOLDER_NAME_RULE}`);
    }
    const id = formatGithubRef({ ...parentRef, subpath: subpath === "." ? undefined : subpath });
    const dir = subpath === "." ? repoDir : path.join(repoDir, ...subpath.split("/"));
    return {
      id,
      key: githubKey(id, repoDir, dir),
      commit: parent.commit,
      load: () => {
        if (!fs.existsSync(dir)) throw new Error(`${where}, but that folder is not in the repository.`);
        assertInsideRepository(dir, repoDir, where);
        return loadPackFromDir(dir, id, { repoDir, commit: parent.commit });
      }
    };
  }
  if (parent.source.startsWith("local:") && parent.rootDir) {
    const dir = path.resolve(parent.rootDir, entry);
    return {
      id: `local:${dir}`,
      key: `local:${realPathOrSelf(dir)}`,
      load: () => {
        if (!fs.existsSync(dir)) throw new Error(`${where}, but ${dir} does not exist.`);
        return loadPackFromDir(dir, `local:${dir}`);
      }
    };
  }
  throw new Error(`${where}, but a relative path only works from a pack in a folder or repository.`);
}

/**
 * Loads the given packs together with everything they include, each pack
 * once. An included pack comes before the pack that includes it, so the
 * including pack's rules and settings are applied last.
 *
 * A pack that is asked for directly always wins over a copy reached through
 * an include, whatever the order or pinned ref, so its own pin decides what
 * is installed. Packs named in `exclude` are never brought in by an include.
 * Included packs are never pinned on their own: a neighbour shares the
 * including pack's commit and a built-in ships with vibepack.
 */
export function loadPacks(
  sourceRefs: string[],
  options: LoadPackOptions & { exclude?: Iterable<string> }
): LoadedPack[] {
  const exclude = new Set<string>();
  for (const ref of options.exclude ?? []) {
    exclude.add(ref);
    if (ref.startsWith("gh:")) {
      try {
        exclude.add(githubKey(ref));
        const repoDir = path.join(options.packsCacheDir, githubCacheName(ref));
        const { subpath } = parseGithubRef(ref);
        if (subpath) exclude.add(githubKey(ref, repoDir, path.join(repoDir, ...subpath.split("/"))));
      } catch {
        // An unusable reference excludes nothing.
      }
    }
    if (ref.startsWith("local:")) {
      exclude.add(`local:${realPathOrSelf(expandTilde(ref.slice("local:".length), options.homeDir))}`);
    }
  }
  const byKey = new Map<string, LoadedPack>();
  const direct: LoadedPack[] = [];
  const askedFor = new Map<string, string>();
  for (const ref of sourceRefs) {
    // Decide this before loading: loading a second version would switch the files the first was read from.
    if (ref.startsWith("gh:")) {
      const parsed = parseGithubRef(ref);
      const key = githubKey(ref);
      const earlier = askedFor.get(key);
      if (earlier !== undefined) {
        if (parseGithubRef(earlier).gitRef === parsed.gitRef) continue;
        throw new Error(
          `${earlier} and ${ref} are the same pack at two versions. Remove one of them: only one version of a pack can be installed.`
        );
      }
      askedFor.set(key, ref);
    }
    const pack = loadPack(ref, options);
    const key = packKey(pack);
    if (byKey.has(key)) continue;
    byKey.set(key, pack);
    direct.push(pack);
  }

  const ordered: LoadedPack[] = [];
  const done = new Set<string>();
  const visit = (pack: LoadedPack, chain: Array<{ key: string; id: string }>): void => {
    const key = packKey(pack);
    if (chain.some((link) => link.key === key)) {
      throw new Error(`Packs include each other in a loop: ${[...chain.map((link) => link.id), pack.id].join(" -> ")}`);
    }
    if (done.has(key)) return;
    done.add(key);
    for (const entry of pack.manifest.includes ?? []) {
      const target = resolveInclude(pack, entry, options);
      if (exclude.has(target.id) || exclude.has(target.key)) continue;
      let child = byKey.get(target.key);
      if (child?.includedBy && target.commit && child.commit && child.commit !== target.commit) {
        throw new Error(
          `${child.includedBy} and ${pack.id} both include ${target.id}, but from different versions (${child.commit.slice(0, 7)} and ${target.commit.slice(0, 7)}). Follow ${target.id} directly to choose the one to install.`
        );
      }
      if (!child) {
        child = target.load();
        child.includedBy = pack.id;
        byKey.set(target.key, child);
      }
      visit(child, [...chain, { key, id: pack.id }]);
    }
    ordered.push(pack);
  };

  for (const pack of direct) visit(pack, []);
  return ordered;
}
