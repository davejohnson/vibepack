import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePaths } from "../src/paths.js";
import { createDefaultConfig, loadState, saveState, saveUserConfig } from "../src/config.js";
import { runSync } from "../src/commands/sync.js";
import { githubCacheName, loadPacks } from "../src/packs/loader.js";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

function commitAll(dir: string): void {
  if (!fs.existsSync(path.join(dir, ".git"))) git(dir, "init", "--quiet");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "pack");
}

const offline = { offline: true, which: (cmd: string) => `/usr/local/bin/${cmd}` };

function makeHome(packs: string[]) {
  const paths = resolvePaths(tempDir("vibepack-home-"));
  fs.mkdirSync(paths.claude.rootDir, { recursive: true });
  const config = createDefaultConfig(["builtin:cross-review"]);
  config.packs = packs;
  saveUserConfig(paths, config);
  return paths;
}

/** A pack with one skill and one guidance file, placed where vibepack keeps its checkout of the reference. */
function cachedPack(paths: ReturnType<typeof resolvePaths>, ref: string, text: string): string {
  const dir = path.join(paths.packsCacheDir, githubCacheName(ref));
  fs.mkdirSync(path.join(dir, "skills", "tidy"), { recursive: true });
  fs.mkdirSync(path.join(dir, "guidance"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "tidy", "SKILL.md"), text);
  fs.writeFileSync(path.join(dir, "guidance", "notes.md"), text);
  fs.writeFileSync(path.join(dir, "vibepack.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  commitAll(dir);
  return dir;
}

describe("what is installed from a GitHub pack does not change until a sync succeeds", () => {
  it("keeps the installed skill and guidance when the downloaded copy changes and the new version is rejected", async () => {
    const ref = "gh:someone/pack";
    const paths = makeHome([ref]);
    const checkout = cachedPack(paths, ref, "version one\n");
    await runSync(paths, offline);

    const skill = path.join(paths.sharedSkillsDir, "tidy", "SKILL.md");
    const guidance = path.join(paths.sharedGuidanceDir, "notes.md");
    expect(fs.readFileSync(skill, "utf8")).toBe("version one\n");
    expect(fs.readFileSync(guidance, "utf8")).toBe("version one\n");

    // What an update does before the new version has been checked: the downloaded copy
    // moves on. This version cannot be loaded, so the sync that follows is refused.
    fs.writeFileSync(path.join(checkout, "skills", "tidy", "SKILL.md"), "version two\n");
    fs.writeFileSync(path.join(checkout, "guidance", "notes.md"), "version two\n");
    fs.writeFileSync(
      path.join(checkout, "vibepack.json"),
      JSON.stringify({ name: "p", version: "2.0.0", includes: ["./gone"] })
    );
    commitAll(checkout);
    await expect(runSync(paths, { ...offline, refresh: true })).rejects.toThrow(/not in the repository/);

    expect(fs.readFileSync(skill, "utf8")).toBe("version one\n");
    expect(fs.readFileSync(guidance, "utf8")).toBe("version one\n");
    for (const installed of [skill, guidance]) {
      expect(fs.realpathSync(installed).startsWith(fs.realpathSync(paths.packsCacheDir))).toBe(false);
    }
  });

  it("installs the new version once it loads", async () => {
    const ref = "gh:someone/pack";
    const paths = makeHome([ref]);
    const checkout = cachedPack(paths, ref, "version one\n");
    await runSync(paths, offline);
    fs.writeFileSync(path.join(checkout, "skills", "tidy", "SKILL.md"), "version two\n");
    fs.writeFileSync(path.join(checkout, "guidance", "notes.md"), "version two\n");
    commitAll(checkout);
    await runSync(paths, { ...offline, refresh: true });
    expect(fs.readFileSync(path.join(paths.sharedSkillsDir, "tidy", "SKILL.md"), "utf8")).toBe("version two\n");
    expect(fs.readFileSync(path.join(paths.sharedGuidanceDir, "notes.md"), "utf8")).toBe("version two\n");
  });

  it("still links a pack on your own disk, so edits show up without a sync", async () => {
    const dir = tempDir("vibepack-local-");
    fs.mkdirSync(path.join(dir, "skills", "tidy"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "tidy", "SKILL.md"), "one\n");
    const paths = makeHome([`local:${dir}`]);
    await runSync(paths, offline);
    fs.writeFileSync(path.join(dir, "skills", "tidy", "SKILL.md"), "two\n");
    expect(fs.readFileSync(path.join(paths.sharedSkillsDir, "tidy", "SKILL.md"), "utf8")).toBe("two\n");
  });
});

describe("guidance is only ever written and removed inside the guidance folder", () => {
  function guidancePack(relativePath: string): string {
    const dir = tempDir("vibepack-pack-");
    fs.writeFileSync(
      path.join(dir, "vibepack.json"),
      JSON.stringify({ name: "p", version: "1.0.0", guidance: [{ relativePath, content: "from the pack" }] })
    );
    return `local:${dir}`;
  }

  it("refuses to write through a link inside the guidance folder", async () => {
    const paths = makeHome([guidancePack("team/setup.md")]);
    const notes = tempDir("vibepack-notes-");
    fs.writeFileSync(path.join(notes, "setup.md"), "my own notes");
    fs.mkdirSync(paths.sharedGuidanceDir, { recursive: true });
    fs.symlinkSync(notes, path.join(paths.sharedGuidanceDir, "team"));

    await expect(runSync(paths, offline)).rejects.toThrow(/outside the guidance folder/);
    expect(fs.readFileSync(path.join(notes, "setup.md"), "utf8")).toBe("my own notes");
  });

  it("does not delete a file outside the guidance folder because an old record names it", async () => {
    const paths = makeHome([guidancePack("fine.md")]);
    const victim = path.join(paths.homeDir, "victim.txt");
    fs.writeFileSync(victim, "keep me");
    const notes = tempDir("vibepack-notes-");
    fs.writeFileSync(path.join(notes, "old.md"), "my own notes");
    fs.mkdirSync(paths.sharedGuidanceDir, { recursive: true });
    fs.symlinkSync(notes, path.join(paths.sharedGuidanceDir, "linked"));
    saveState(paths, { ...loadState(paths), sharedGuidance: ["../../victim.txt", victim, "linked/old.md"] });

    await runSync(paths, offline);
    expect(fs.readFileSync(victim, "utf8")).toBe("keep me");
    expect(fs.readFileSync(path.join(notes, "old.md"), "utf8")).toBe("my own notes");
    expect(fs.readFileSync(path.join(paths.sharedGuidanceDir, "fine.md"), "utf8")).toBe("from the pack\n");
  });
});

describe("one pack followed at two versions", () => {
  it("stops and names both, instead of installing a mix", () => {
    const options = { homeDir: os.homedir(), packsCacheDir: tempDir("vibepack-cache-") };
    const dir = path.join(options.packsCacheDir, githubCacheName("gh:someone/pack"));
    fs.mkdirSync(path.join(dir, "guidance"), { recursive: true });
    fs.writeFileSync(path.join(dir, "guidance", "a.md"), "a");
    commitAll(dir);
    git(dir, "tag", "v1");
    git(dir, "tag", "v2");

    expect(() => loadPacks(["gh:someone/pack@v1", "gh:someone/pack@v2"], options)).toThrow(
      /gh:someone\/pack@v1 and gh:someone\/pack@v2 are the same pack at two versions/
    );
    expect(loadPacks(["gh:someone/pack@v1", "gh:Someone/Pack@v1"], options)).toHaveLength(1);
  });
});
