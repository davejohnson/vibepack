import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePaths } from "../src/paths.js";
import { createDefaultConfig, loadLockfile, loadUserConfig, saveUserConfig } from "../src/config.js";
import { runAddPack } from "../src/commands/manage.js";
import { runPublish } from "../src/commands/publish.js";
import { formatSyncReport, runSync } from "../src/commands/sync.js";
import { loadPacks, parseGithubRef } from "../src/packs/loader.js";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

/** Writes a pack with one guidance file named after it, plus any includes. */
function writePack(dir: string, name: string, includes?: string[]): void {
  fs.mkdirSync(path.join(dir, "guidance"), { recursive: true });
  fs.writeFileSync(path.join(dir, "guidance", `${name}.md`), `# ${name}\n`);
  fs.writeFileSync(path.join(dir, "vibepack.json"), JSON.stringify({ name, version: "1.0.0", includes }));
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

function commitAll(dir: string): string {
  git(dir, "init", "--quiet");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "packs");
  return git(dir, "rev-parse", "HEAD");
}

function makeHome() {
  const paths = resolvePaths(tempDir("vibepack-home-"));
  fs.mkdirSync(paths.claude.rootDir, { recursive: true });
  const config = createDefaultConfig(["builtin:cross-review"]);
  config.packs = [];
  saveUserConfig(paths, config);
  return paths;
}

function loadOptions(packsCacheDir = tempDir("vibepack-cache-")) {
  return { homeDir: os.homedir(), packsCacheDir };
}

/**
 * Puts a repository holding several packs where vibepack keeps its checkout
 * of `gh:someone/packs/<folder>`, so loading it needs no network.
 */
function cachedGithubRepo(cacheDir: string, folder: string, build: (repoDir: string) => void): string {
  const repoDir = path.join(cacheDir, `someone__packs__${folder}`);
  fs.mkdirSync(repoDir, { recursive: true });
  build(repoDir);
  return commitAll(repoDir);
}

describe("GitHub pack references", () => {
  it("accept a folder inside the repository, with or without a pinned ref", () => {
    expect(parseGithubRef("gh:someone/packs")).toEqual({ owner: "someone", repo: "packs", subpath: undefined, gitRef: undefined });
    expect(parseGithubRef("gh:someone/packs/stacks/go@v2")).toEqual({
      owner: "someone",
      repo: "packs",
      subpath: "stacks/go",
      gitRef: "v2"
    });
  });

  it("refuse a path that could leave the repository", () => {
    for (const ref of ["gh:someone/packs/..", "gh:someone/packs/a/../../b", "gh:someone/packs//a", "gh:someone/packs/./a"]) {
      expect(() => parseGithubRef(ref), ref).toThrow(/folder inside the repository/);
    }
  });

  it("load a pack from a folder and record the repository's commit", () => {
    const cacheDir = tempDir("vibepack-cache-");
    const commit = cachedGithubRepo(cacheDir, "security", (repo) => writePack(path.join(repo, "security"), "security"));

    const [pack] = loadPacks(["gh:someone/packs/security"], loadOptions(cacheDir));
    expect(pack.id).toBe("gh:someone/packs/security");
    expect(pack.guidance.map((g) => g.relativePath)).toEqual(["security.md"]);
    expect(pack.commit).toBe(commit);
  });

  it("say so when the folder is not in the repository", () => {
    const cacheDir = tempDir("vibepack-cache-");
    cachedGithubRepo(cacheDir, "missing", (repo) => writePack(path.join(repo, "security"), "security"));
    expect(() => loadPacks(["gh:someone/packs/missing"], loadOptions(cacheDir))).toThrow(/no folder "missing"/);
  });
});

describe("packs that include other packs", () => {
  it("bring in each included pack once, before the pack that includes it", () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "security"), "security", ["../core"]);
    writePack(path.join(root, "all"), "all", ["../core", "../security", "builtin:cross-review"]);

    const packs = loadPacks([`local:${path.join(root, "all")}`], loadOptions());
    expect(packs.map((p) => p.manifest.name)).toEqual(["core", "security", "cross-review", "all"]);
    expect(packs.map((p) => p.includedBy !== undefined)).toEqual([true, true, true, false]);
  });

  it("do not mark a pack as only included when it was also asked for directly", () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "all"), "all", ["../core"]);

    const packs = loadPacks([`local:${path.join(root, "all")}`, `local:${path.join(root, "core")}`], loadOptions());
    expect(packs.map((p) => [p.manifest.name, p.includedBy !== undefined])).toEqual([
      ["core", false],
      ["all", false]
    ]);
  });

  it("stop with the chain when packs include each other", () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "a"), "a", ["../b"]);
    writePack(path.join(root, "b"), "b", ["../a"]);
    expect(() => loadPacks([`local:${path.join(root, "a")}`], loadOptions())).toThrow(/in a loop: .*a -> .*b -> .*a/);
  });

  it("read a GitHub pack's neighbours from the same checkout and commit", () => {
    const cacheDir = tempDir("vibepack-cache-");
    const commit = cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core"), "core");
      writePack(path.join(repo, "all"), "all", ["../core"]);
    });
    git(path.join(cacheDir, "someone__packs__all"), "tag", "v1");

    const packs = loadPacks(["gh:someone/packs/all@v1"], loadOptions(cacheDir));
    expect(packs.map((p) => p.id)).toEqual(["gh:someone/packs/core@v1", "gh:someone/packs/all@v1"]);
    expect(packs.map((p) => p.commit)).toEqual([commit, commit]);
  });

  it("refuse an include that leaves a GitHub pack's repository or reads the follower's disk", () => {
    for (const [include, message] of [
      ["../../elsewhere", /outside its repository/],
      ["local:/etc", /not allowed/],
      ["/etc", /not allowed/],
      ["~/.ssh", /not allowed/],
      ["someone/other", /not allowed/]
    ] as const) {
      const cacheDir = tempDir("vibepack-cache-");
      cachedGithubRepo(cacheDir, "all", (repo) => writePack(path.join(repo, "all"), "all", [include]));
      expect(() => loadPacks(["gh:someone/packs/all"], loadOptions(cacheDir)), include).toThrow(message);
    }
  });

  it("install and pin the included packs when the including pack is added", async () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "all"), "all", ["../core"]);
    const paths = makeHome();
    const all = `local:${path.join(root, "all")}`;
    const core = `local:${path.join(root, "core")}`;

    await runAddPack(paths, all, { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([all]);

    const report = await runSync(paths, { offline: true, which: (cmd: string) => `/usr/local/bin/${cmd}` });
    for (const name of ["core.md", "all.md"]) {
      expect(fs.existsSync(path.join(paths.homeDir, ".agents", "guidance", name)), name).toBe(true);
    }
    expect(Object.keys(loadLockfile(paths).packs).sort()).toEqual([all, core].sort());
    expect(formatSyncReport(report)).toContain(`${core} (included by ${all})`);
  });
});

describe("publishing a pack that sits in a folder of its repository", () => {
  const run = (cmd: string, args: string[]) => {
    if (cmd === "gh") return { ok: true, stdout: "PUBLIC", stderr: "", status: 0 };
    if (args.includes("get-url")) return { ok: true, stdout: "git@github.com:someone/packs.git", stderr: "", status: 0 };
    try {
      return { ok: true, stdout: execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe" }).trim(), stderr: "", status: 0 };
    } catch {
      return { ok: false, stdout: "", stderr: "failed", status: 1 };
    }
  };

  it("gives a follow line that names the folder", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "core"), "core");
    writePack(path.join(repo, "stacks", "go"), "go", ["../../core", "builtin:cross-review"]);
    commitAll(repo);

    const report = runPublish(path.join(repo, "stacks", "go"), { run });
    expect(report.problems).toEqual([]);
    expect(report.followCommand).toBe("npx vibepack add gh:someone/packs/stacks/go");
    expect(report.contents[0]).toEqual({ label: "Includes", detail: "../../core and builtin:cross-review" });
  });

  it("blocks includes that followers could not get", () => {
    const outside = tempDir("vibepack-outside-");
    writePack(outside, "outside");
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "go"), "go", [`../../${path.basename(outside)}`, "local:/somewhere", "../gone"]);
    commitAll(repo);

    const report = runPublish(path.join(repo, "go"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems).toHaveLength(3);
    expect(report.problems.join(" ")).toContain("followers cannot get");
    expect(report.problems.join(" ")).toContain('"../gone", but that folder does not exist');
  });
});
