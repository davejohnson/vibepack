import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePaths } from "../src/paths.js";
import { createDefaultConfig, loadUserConfig, saveUserConfig } from "../src/config.js";
import { runInit } from "../src/commands/init.js";
import { runAddPack, runRemovePack } from "../src/commands/manage.js";
import { runSync } from "../src/commands/sync.js";

const startDir = process.cwd();
const tmpDirs: string[] = [];
afterEach(() => {
  process.chdir(startDir);
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

function makePack(): string {
  const dir = tempDir("vibepack-localpack-");
  fs.mkdirSync(path.join(dir, "skills", "tidy"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "tidy", "SKILL.md"), "# tidy\n");
  return dir;
}

function makeHome() {
  const home = tempDir("vibepack-home-");
  const paths = resolvePaths(home);
  fs.mkdirSync(paths.claude.rootDir, { recursive: true });
  return paths;
}

/** A home whose config already exists with no packs, so only the pack under test is present. */
function makeHomeWithEmptyConfig() {
  const paths = makeHome();
  const config = createDefaultConfig(["builtin:cross-review"]);
  config.packs = [];
  saveUserConfig(paths, config);
  return paths;
}

const offline = { offline: true, which: (cmd: string) => `/usr/local/bin/${cmd}` };

describe("local packs given as a relative path", () => {
  it("still sync after `add local:.` when the next command runs from another folder", async () => {
    const paths = makeHomeWithEmptyConfig();
    const packDir = makePack();

    process.chdir(packDir);
    await runAddPack(paths, "local:.", { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([`local:${packDir}`]);

    process.chdir(tempDir("vibepack-elsewhere-"));
    await runSync(paths, offline);
    expect(fs.existsSync(path.join(paths.claude.skillsDir, "tidy", "SKILL.md"))).toBe(true);
  });

  it("stores an absolute path for ./, ../ and bare . forms, and leaves ~ and absolute paths alone", async () => {
    const packDir = makePack();
    const inside = path.join(packDir, "skills");

    for (const [cwd, given] of [
      [packDir, "."],
      [packDir, "./"],
      [inside, ".."],
      [inside, "../"],
      [inside, "local:.."],
      [os.tmpdir(), packDir],
      [os.tmpdir(), `local:${packDir}`]
    ] as const) {
      const paths = makeHomeWithEmptyConfig();
      process.chdir(cwd);
      await runAddPack(paths, given, { noSync: true });
      expect(loadUserConfig(paths)!.packs, `${given} from ${cwd}`).toEqual([`local:${packDir}`]);
    }

    const paths = makeHomeWithEmptyConfig();
    const homePack = path.join(paths.homeDir, "my-pack");
    fs.cpSync(packDir, homePack, { recursive: true });
    await runAddPack(paths, "local:~/my-pack", { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual(["local:~/my-pack"]);
  });

  it("stores an absolute path when init is given a relative pack", async () => {
    const paths = makeHome();
    const packDir = makePack();
    process.chdir(packDir);
    await runInit(paths, { packs: ["local:."], noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([`local:${packDir}`]);
  });

  it("removes a pack by relative path, including one an older version stored as relative", async () => {
    const paths = makeHomeWithEmptyConfig();
    const packDir = makePack();
    process.chdir(packDir);
    await runAddPack(paths, "local:.", { noSync: true });
    await runRemovePack(paths, "local:.", { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([]);

    const configFile = paths.configFile;
    const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    config.packs = ["local:."];
    fs.writeFileSync(configFile, JSON.stringify(config));
    await runRemovePack(paths, "local:.", { noSync: true });
    expect(loadUserConfig(paths)!.packs).toEqual([]);
  });
});
