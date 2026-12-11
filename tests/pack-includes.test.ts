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
import { githubCacheName, loadPack, loadPacks, parseGithubRef } from "../src/packs/loader.js";
import { formatNewReport, runNew } from "../src/commands/new.js";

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
  const repoDir = path.join(cacheDir, githubCacheName(`gh:someone/packs/${folder}`));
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
    fs.renameSync(path.join(cacheDir, githubCacheName("gh:someone/packs/all")), path.join(cacheDir, githubCacheName("gh:someone/packs/all@v1")));
    git(path.join(cacheDir, githubCacheName("gh:someone/packs/all@v1")), "tag", "v1");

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
      ["someone/other", /not allowed/],
      ["gh:someone/other", /not allowed/]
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
    // A neighbour comes from the including pack's own checkout, so the one pin covers both.
    expect(Object.keys(loadLockfile(paths).packs)).toEqual([all]);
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

describe("review findings: packs from GitHub stay inside their repository", () => {
  it("refuse a pack folder or a neighbour that is a link to somewhere else on disk", () => {
    const outside = tempDir("vibepack-outside-");
    writePack(outside, "outside");

    const direct = tempDir("vibepack-cache-");
    cachedGithubRepo(direct, "security", (repo) => fs.symlinkSync(outside, path.join(repo, "security")));
    expect(() => loadPacks(["gh:someone/packs/security"], loadOptions(direct))).toThrow(/outside its repository/);

    const included = tempDir("vibepack-cache-");
    cachedGithubRepo(included, "all", (repo) => {
      fs.symlinkSync(outside, path.join(repo, "core"));
      writePack(path.join(repo, "all"), "all", ["../core"]);
    });
    expect(() => loadPacks(["gh:someone/packs/all"], loadOptions(included))).toThrow(/outside its repository/);
  });

  it("refuse folder names that are not safe to paste into a shell", () => {
    for (const ref of ["gh:someone/packs/team tools", "gh:someone/packs/a;b", "gh:someone/packs/$(x)", "gh:someone/packs/a`b`"]) {
      expect(() => parseGithubRef(ref), ref).toThrow(/letters, numbers/);
    }
  });

  it("keep a separate checkout for each repository, folder and pinned ref", () => {
    const names = [
      "gh:org/packs/core",
      "gh:org/packs__core",
      "gh:org/packs/core@v1",
      "gh:org/packs/core@v2",
      "gh:org/packs@core",
      "gh:org/packs"
    ].map(githubCacheName);
    expect(new Set(names).size).toBe(names.length - 1);
    // A pack at the top of its repository keeps the checkout it always had, pinned or not,
    // so upgrading vibepack does not force a fresh download.
    expect(githubCacheName("gh:org/packs")).toBe("org__packs");
    expect(githubCacheName("gh:org/packs@core")).toBe("org__packs");
    for (const name of names) expect(name).not.toMatch(/[\/\\]/);
  });
});

describe("review findings: one answer when a pack is reached more than one way", () => {
  it("use the directly followed copy and its pin, whatever the order", () => {
    const cacheDir = tempDir("vibepack-cache-");
    const coreCommit = cachedGithubRepo(cacheDir, "core", (repo) => writePack(path.join(repo, "core"), "core"));
    const allCommit = cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core"), "core");
      fs.writeFileSync(path.join(repo, "core", "guidance", "newer.md"), "newer");
      writePack(path.join(repo, "all"), "all", ["../core"]);
    });
    expect(coreCommit).not.toBe(allCommit);

    for (const order of [
      ["gh:someone/packs/all", "gh:someone/packs/core"],
      ["gh:someone/packs/core", "gh:someone/packs/all"]
    ]) {
      const packs = loadPacks(order, loadOptions(cacheDir));
      const core = packs.filter((p) => p.id === "gh:someone/packs/core");
      expect(core, order.join(",")).toHaveLength(1);
      expect(core[0].commit).toBe(coreCommit);
      expect(core[0].includedBy).toBeUndefined();
      expect(packs.at(-1)!.id).toBe("gh:someone/packs/all");
    }
  });

  it("treat ~ and absolute spellings of one local folder as the same pack", () => {
    const home = tempDir("vibepack-home-");
    writePack(path.join(home, "packs", "core"), "core");
    writePack(path.join(home, "packs", "all"), "all", ["../core"]);

    const packs = loadPacks(["local:~/packs/core", `local:${path.join(home, "packs", "all")}`], {
      homeDir: home,
      packsCacheDir: tempDir("vibepack-cache-")
    });
    expect(packs.map((p) => p.manifest.name)).toEqual(["core", "all"]);
    expect(packs[0].id).toBe("local:~/packs/core");
  });
});

describe("review findings: profiles", () => {
  const offline = { offline: true, which: (cmd: string) => `/usr/local/bin/${cmd}` };

  function packsOnDisk() {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "all"), "all", ["../core"]);
    return { all: `local:${path.join(root, "all")}`, core: `local:${path.join(root, "core")}` };
  }

  it("leave another profile's direct pin alone when this profile reaches the same pack as a neighbour", async () => {
    const paths = makeHome();
    const cache = paths.packsCacheDir;
    const coreDir = path.join(cache, githubCacheName("gh:someone/packs/core"));
    fs.mkdirSync(coreDir, { recursive: true });
    writePack(path.join(coreDir, "core"), "core");
    const coreCommit = commitAll(coreDir);
    const allDir = path.join(cache, githubCacheName("gh:someone/packs/all"));
    fs.mkdirSync(allDir, { recursive: true });
    writePack(path.join(allDir, "core"), "core");
    fs.writeFileSync(path.join(allDir, "core", "guidance", "newer.md"), "newer");
    writePack(path.join(allDir, "all"), "all", ["../core"]);
    commitAll(allDir);

    const config = loadUserConfig(paths)!;
    config.profiles = { a: { packs: ["gh:someone/packs/core"] }, b: { packs: ["gh:someone/packs/all"] } };
    saveUserConfig(paths, config);

    await runSync(paths, { ...offline, profile: "a" });
    await runSync(paths, { ...offline, profile: "b" });
    expect(loadLockfile(paths).packs["gh:someone/packs/core"].commit).toBe(coreCommit);
  });

  it("honour an exclusion written with ~ when the pack is included by its absolute path", async () => {
    const paths = makeHome();
    writePack(path.join(paths.homeDir, "packs", "core"), "core");
    writePack(path.join(paths.homeDir, "packs", "all"), "all", ["../core"]);
    const packs = loadPacks(["local:~/packs/all"], {
      homeDir: paths.homeDir,
      packsCacheDir: paths.packsCacheDir,
      exclude: ["local:~/packs/core"]
    });
    expect(packs.map((p) => p.manifest.name)).toEqual(["all"]);
  });

  it("let a profile add a pack whose unavailable include that profile excludes", async () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "all"), "all", ["../gone"]);
    const all = `local:${path.join(root, "all")}`;
    const paths = makeHome();
    const config = loadUserConfig(paths)!;
    config.profiles = { b: { excludePacks: [`local:${path.join(root, "gone")}`] } };
    saveUserConfig(paths, config);

    await runAddPack(paths, all, { noSync: true, profile: "b" });
    expect(loadUserConfig(paths)!.profiles!.b.packs).toEqual([all]);
    await expect(runAddPack(paths, all, { noSync: true })).rejects.toThrow(/does not exist/);
  });

  it("do not bring back a pack the profile excludes because another pack includes it", async () => {
    const { all, core } = packsOnDisk();
    const paths = makeHome();
    const config = loadUserConfig(paths)!;
    config.packs = [core, all];
    config.profiles = { b: { excludePacks: [core] } };
    saveUserConfig(paths, config);

    const report = await runSync(paths, { ...offline, profile: "b" });
    expect(report.packs.map((p) => p.id)).toEqual([all]);
    expect(fs.existsSync(path.join(paths.homeDir, ".agents", "guidance", "core.md"))).toBe(false);
    expect(fs.existsSync(path.join(paths.homeDir, ".agents", "guidance", "all.md"))).toBe(true);
  });
});

describe("review findings: publish and new", () => {
  const run = (cmd: string, args: string[]) => {
    if (cmd === "gh") return { ok: true, stdout: "PUBLIC", stderr: "", status: 0 };
    if (args.includes("get-url")) return { ok: true, stdout: "git@github.com:someone/packs.git", stderr: "", status: 0 };
    try {
      return { ok: true, stdout: execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe" }).trim(), stderr: "", status: 0 };
    } catch {
      return { ok: false, stdout: "", stderr: "failed", status: 1 };
    }
  };

  it("publish blocks an include that is a file, is the pack itself, or is not a pack", () => {
    const repo = tempDir("vibepack-repo-");
    fs.mkdirSync(path.join(repo, "empty"));
    fs.writeFileSync(path.join(repo, "notes.md"), "notes");
    writePack(path.join(repo, "go"), "go", ["../notes.md", "./", "../empty"]);
    commitAll(repo);

    const report = runPublish(path.join(repo, "go"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems).toHaveLength(3);
  });

  it("publish blocks a folder name that is not safe to paste into a shell", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "team tools"), "team");
    commitAll(repo);

    const report = runPublish(path.join(repo, "team tools"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems.join(" ")).toContain("letters, numbers");
  });

  it("new --from keeps built-in includes and says which neighbours to follow separately", () => {
    const cacheDir = tempDir("vibepack-cache-");
    cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core"), "core");
      writePack(path.join(repo, "all"), "all", ["../core", "builtin:cross-review"]);
    });
    const source = loadPack("gh:someone/packs/all", loadOptions(cacheDir));

    const result = runNew("mine", { cwd: tempDir("vibepack-new-"), from: source });
    const manifest = JSON.parse(fs.readFileSync(path.join(result.dir, "vibepack.json"), "utf8"));
    // The neighbour lives in someone else's repository, so the copy cannot include it.
    expect(manifest.includes).toEqual(["builtin:cross-review"]);
    expect(result.leftOut).toEqual(["gh:someone/packs/core"]);
    expect(formatNewReport(result)).toContain("npx vibepack add gh:someone/packs/core");
  });
});

describe("second review: files a GitHub pack may read", () => {
  it("refuse rule, skill and guidance files that are links to somewhere else on disk", () => {
    const outside = tempDir("vibepack-outside-");
    fs.writeFileSync(path.join(outside, "secret.md"), "secret");
    fs.mkdirSync(path.join(outside, "skill"));
    fs.writeFileSync(path.join(outside, "skill", "SKILL.md"), "# s");

    const cases: Array<(pack: string) => void> = [
      (pack) => {
        fs.symlinkSync(path.join(outside, "secret.md"), path.join(pack, "rules.md"));
        fs.writeFileSync(path.join(pack, "vibepack.json"), JSON.stringify({ name: "p", version: "1", rules: [{ file: "rules.md" }] }));
      },
      (pack) => {
        fs.writeFileSync(path.join(pack, "vibepack.json"), JSON.stringify({ name: "p", version: "1", rules: [{ file: "../../../secret.md" }] }));
      },
      (pack) => fs.symlinkSync(path.join(outside, "secret.md"), path.join(pack, "guidance", "leak.md")),
      (pack) => {
        fs.mkdirSync(path.join(pack, "skills"));
        fs.symlinkSync(path.join(outside, "skill"), path.join(pack, "skills", "leak"));
      },
      (pack) => {
        fs.mkdirSync(path.join(pack, "skills", "leak"), { recursive: true });
        fs.symlinkSync(path.join(outside, "skill", "SKILL.md"), path.join(pack, "skills", "leak", "SKILL.md"));
      }
    ];
    for (const [index, plant] of cases.entries()) {
      const cacheDir = tempDir("vibepack-cache-");
      cachedGithubRepo(cacheDir, "p", (repo) => {
        writePack(path.join(repo, "p"), "p");
        plant(path.join(repo, "p"));
      });
      expect(() => loadPacks(["gh:someone/packs/p"], loadOptions(cacheDir)), `case ${index}`).toThrow(/outside its repository/);
    }
  });

  it("refuse a neighbour whose folder name could be mistaken for a pinned ref", () => {
    const cacheDir = tempDir("vibepack-cache-");
    cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core@v1"), "core");
      writePack(path.join(repo, "all"), "all", ["../core@v1"]);
    });
    expect(() => loadPacks(["gh:someone/packs/all"], loadOptions(cacheDir))).toThrow(/letters, numbers/);
  });
});

describe("second review: publish and new", () => {
  const run = (cmd: string, args: string[]) => {
    if (cmd === "gh") return { ok: true, stdout: "PUBLIC", stderr: "", status: 0 };
    if (args.includes("get-url")) return { ok: true, stdout: "git@github.com:someone/packs.git", stderr: "", status: 0 };
    try {
      return { ok: true, stdout: execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe" }).trim(), stderr: "", status: 0 };
    } catch {
      return { ok: false, stdout: "", stderr: "failed", status: 1 };
    }
  };

  it("publish blocks neighbours that include each other", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "a"), "a", ["../b"]);
    writePack(path.join(repo, "b"), "b", ["../a"]);
    commitAll(repo);
    const report = runPublish(path.join(repo, "a"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems.join(" ")).toContain("loop");
  });

  it("publish accepts a nested pack that includes the pack at the top of the repository", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(repo, "top");
    writePack(path.join(repo, "go"), "go", ["../"]);
    commitAll(repo);
    const report = runPublish(path.join(repo, "go"), { run });
    expect(report.problems).toEqual([]);
    expect(report.followCommand).toBe("npx vibepack add gh:someone/packs/go");
  });

  it("new --from a pack on disk makes a copy that still loads with its includes", () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "all"), "all", ["../core"]);
    const source = loadPack(`local:${path.join(root, "all")}`, loadOptions());

    const result = runNew("mine", { cwd: tempDir("vibepack-new-"), from: source });
    const packs = loadPacks([`local:${result.dir}`], loadOptions());
    expect(packs.map((p) => p.manifest.name)).toEqual(["core", "mine"]);
  });
});

describe("third review", () => {
  const offline = { offline: true, which: (cmd: string) => `/usr/local/bin/${cmd}` };
  const run = (cmd: string, args: string[]) => {
    if (cmd === "gh") return { ok: true, stdout: "PUBLIC", stderr: "", status: 0 };
    if (args.includes("get-url")) return { ok: true, stdout: "git@github.com:someone/packs.git", stderr: "", status: 0 };
    try {
      return { ok: true, stdout: execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe" }).trim(), stderr: "", status: 0 };
    } catch {
      return { ok: false, stdout: "", stderr: "failed", status: 1 };
    }
  };

  it("refuse guidance that names a destination outside the guidance folder", () => {
    for (const relativePath of ["../../.zshrc", "/etc/hosts", "a/../../b.md", "..\\..\\x.md", ""]) {
      const dir = tempDir("vibepack-pack-");
      fs.writeFileSync(
        path.join(dir, "vibepack.json"),
        JSON.stringify({ name: "p", version: "1", guidance: [{ relativePath, content: "x" }] })
      );
      expect(() => loadPacks([`local:${dir}`], loadOptions()), JSON.stringify(relativePath)).toThrow(/guidance/);
    }
  });

  it("refuse owner and repository names that are not plain names", () => {
    for (const ref of ["gh:..\\..\\x/packs", "gh:someone/..", "gh:some one/packs", "gh:someone/pa\\cks", "gh:someone/packs;x"]) {
      expect(() => parseGithubRef(ref), ref).toThrow(/Invalid GitHub pack reference/);
    }
  });

  it("install one copy when a pack is followed at a pinned ref and also included by a bundle", () => {
    const cacheDir = tempDir("vibepack-cache-");
    const pinnedDir = path.join(cacheDir, githubCacheName("gh:someone/packs/core@v1"));
    fs.mkdirSync(pinnedDir, { recursive: true });
    writePack(path.join(pinnedDir, "core"), "core");
    const pinnedCommit = commitAll(pinnedDir);
    git(pinnedDir, "tag", "v1");
    cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core"), "core");
      fs.writeFileSync(path.join(repo, "core", "guidance", "newer.md"), "newer");
      writePack(path.join(repo, "all"), "all", ["../core"]);
    });

    for (const order of [
      ["gh:someone/packs/core@v1", "gh:someone/packs/all"],
      ["gh:someone/packs/all", "gh:someone/packs/core@v1"]
    ]) {
      const packs = loadPacks(order, loadOptions(cacheDir));
      expect(packs.map((p) => p.id), order.join(",")).toEqual(["gh:someone/packs/core@v1", "gh:someone/packs/all"]);
      expect(packs[0].commit).toBe(pinnedCommit);
    }
  });

  it("refuse a broken link inside a GitHub pack", () => {
    const cacheDir = tempDir("vibepack-cache-");
    cachedGithubRepo(cacheDir, "p", (repo) => {
      writePack(path.join(repo, "p"), "p");
      fs.mkdirSync(path.join(repo, "p", "skills", "s"), { recursive: true });
      fs.writeFileSync(path.join(repo, "p", "skills", "s", "SKILL.md"), "# s");
      fs.symlinkSync("/nowhere/that/exists/yet", path.join(repo, "p", "skills", "s", "later.md"));
    });
    expect(() => loadPacks(["gh:someone/packs/p"], loadOptions(cacheDir))).toThrow(/broken link/);
  });

  it("only pin packs that are followed directly", async () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "core"), "core");
    writePack(path.join(root, "all"), "all", ["../core", "builtin:cross-review"]);
    const all = `local:${path.join(root, "all")}`;
    const paths = makeHome();
    await runAddPack(paths, all, { noSync: true });
    await runSync(paths, offline);
    expect(Object.keys(loadLockfile(paths).packs)).toEqual([all]);
  });

  it("add a bundle whose own copy of a pack is unusable when a followed copy takes its place", async () => {
    const paths = makeHome();
    const cache = paths.packsCacheDir;
    const coreDir = path.join(cache, githubCacheName("gh:someone/packs/core"));
    fs.mkdirSync(coreDir, { recursive: true });
    writePack(path.join(coreDir, "core"), "core");
    commitAll(coreDir);
    const allDir = path.join(cache, githubCacheName("gh:someone/packs/all"));
    fs.mkdirSync(allDir, { recursive: true });
    writePack(path.join(allDir, "core"), "core", ["../gone"]);
    writePack(path.join(allDir, "all"), "all", ["../core"]);
    commitAll(allDir);

    await expect(runAddPack(paths, "gh:someone/packs/all", { noSync: true })).rejects.toThrow(/not in the repository/);
    await runAddPack(paths, "gh:someone/packs/core", { noSync: true });
    await runAddPack(paths, "gh:someone/packs/all", { noSync: true });
    const report = await runSync(paths, offline);
    expect(report.packs.map((p) => p.id)).toEqual(["gh:someone/packs/core", "gh:someone/packs/all"]);
  });

  it("publish blocks a neighbour whose own includes are broken", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "core"), "core", ["../gone"]);
    writePack(path.join(repo, "all"), "all", ["../core"]);
    commitAll(repo);
    const report = runPublish(path.join(repo, "all"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems.join(" ")).toContain("../gone");
  });

  it("publish blocks an include of a pack in another repository", () => {
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "all"), "all", ["gh:someone/other"]);
    commitAll(repo);
    const report = runPublish(path.join(repo, "all"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems.join(" ")).toContain("gh:someone/other");
  });

  it("stop when two pinned bundles include the same neighbour from different versions", () => {
    const cacheDir = tempDir("vibepack-cache-");
    for (const bundle of ["a", "b"]) {
      cachedGithubRepo(cacheDir, bundle, (repo) => {
        writePack(path.join(repo, "core"), "core");
        fs.writeFileSync(path.join(repo, "core", "guidance", `${bundle}.md`), bundle);
        writePack(path.join(repo, bundle), bundle, ["../core"]);
      });
    }
    expect(() => loadPacks(["gh:someone/packs/a", "gh:someone/packs/b"], loadOptions(cacheDir))).toThrow(
      /both include gh:someone\/packs\/core, but from different versions/
    );
    const packs = loadPacks(["gh:someone/packs/a"], loadOptions(cacheDir));
    expect(packs.map((p) => p.id)).toEqual(["gh:someone/packs/core", "gh:someone/packs/a"]);
  });

  it("tell folders apart by case, and treat a link to a pack in the repository as that pack", () => {
    const caseSensitive = !fs.existsSync(path.join(os.tmpdir().toUpperCase()));
    const cacheDir = tempDir("vibepack-cache-");
    cachedGithubRepo(cacheDir, "all", (repo) => {
      writePack(path.join(repo, "core"), "core");
      if (caseSensitive) writePack(path.join(repo, "Core"), "upper");
      fs.symlinkSync("core", path.join(repo, "alias"));
      writePack(path.join(repo, "all"), "all", caseSensitive ? ["../core", "../Core", "../alias"] : ["../core", "../alias"]);
    });
    const packs = loadPacks(["gh:someone/packs/all"], loadOptions(cacheDir));
    expect(packs.map((p) => p.manifest.name)).toEqual(caseSensitive ? ["core", "upper", "all"] : ["core", "all"]);

    const excluding = loadPacks(["gh:someone/packs/all"], { ...loadOptions(cacheDir), exclude: ["gh:Someone/Packs/core"] });
    expect(excluding.map((p) => p.manifest.name)).not.toContain("core");
  });

  it("publish blocks a neighbour whose files link to somewhere on the author's disk", () => {
    const outside = tempDir("vibepack-outside-");
    fs.writeFileSync(path.join(outside, "SKILL.md"), "# s");
    const repo = tempDir("vibepack-repo-");
    writePack(path.join(repo, "core"), "core");
    fs.mkdirSync(path.join(repo, "core", "skills"));
    fs.symlinkSync(outside, path.join(repo, "core", "skills", "mine"));
    writePack(path.join(repo, "all"), "all", ["../core"]);
    commitAll(repo);
    const report = runPublish(path.join(repo, "all"), { run });
    expect(report.followCommand).toBeUndefined();
    expect(report.problems.join(" ")).toContain("outside its repository");
  });

  it("add a shared pack on a machine whose active profile excludes one that is not available here", async () => {
    const root = tempDir("vibepack-packs-");
    writePack(path.join(root, "here"), "here");
    const missing = `local:${path.join(root, "workstation-only")}`;
    const paths = makeHome();
    const config = loadUserConfig(paths)!;
    config.packs = [missing];
    config.profiles = { laptop: { excludePacks: [missing] } };
    saveUserConfig(paths, config);
    await runSync(paths, { ...offline, profile: "laptop" });

    await runAddPack(paths, `local:${path.join(root, "here")}`, { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([missing, `local:${path.join(root, "here")}`]);
  });
});
