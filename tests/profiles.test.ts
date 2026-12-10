import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePaths } from "../src/paths.js";
import { createDefaultConfig, loadLockfile, loadState, loadUserConfig, saveUserConfig } from "../src/config.js";
import { assertValidProfileName, isValidProfileName, resolveEffectiveConfig } from "../src/profiles.js";
import { runSync } from "../src/commands/sync.js";
import { runDoctor } from "../src/commands/doctor.js";
import {
  runAddMcp,
  runAddPack,
  runList,
  runProfileCreate,
  runProfileList,
  runProfileRemove,
  runProfileUse,
  runRemoveMcp,
  runRemovePack
} from "../src/commands/manage.js";
import { runPull, runPush } from "../src/commands/remote.js";
import { parseCodexMcpServer } from "../src/mcp/toml.js";
import { runCommand } from "../src/utils/exec.js";
import type { FetchLike } from "../src/mcp/resolver.js";
import type { UserConfig } from "../src/types.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix = "vibepack-profile-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function mockRegistry(versions: Record<string, string>): FetchLike {
  return async (url: string) => {
    const decoded = decodeURIComponent(url);
    for (const [k, v] of Object.entries(versions)) {
      if (decoded.includes(k) || url.includes(k)) {
        return {
          ok: true,
          status: 200,
          json: async () => (url.includes("npmjs.org") ? { version: v } : { info: { version: v } })
        };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

function seedHarnesses(home: string) {
  const paths = resolvePaths(home);
  fs.mkdirSync(path.dirname(paths.agy.cliSettings), { recursive: true });
  fs.mkdirSync(paths.claude.rootDir, { recursive: true });
  fs.mkdirSync(paths.codex.rootDir, { recursive: true });
  return paths;
}

describe("profile name validation and effective config resolution", () => {
  it("validates profile names and rejects reserved or unsafe names", () => {
    expect(isValidProfileName("mac")).toBe(true);
    expect(isValidProfileName("spark")).toBe(true);
    expect(isValidProfileName("dev-box_1.2")).toBe(true);

    expect(isValidProfileName("")).toBe(false);
    expect(isValidProfileName("default")).toBe(false);
    expect(isValidProfileName("DEFAULT")).toBe(false);
    expect(isValidProfileName("../escape")).toBe(false);
    expect(isValidProfileName("mac/dev")).toBe(false);
    expect(isValidProfileName("has space")).toBe(false);
    expect(() => assertValidProfileName("default")).toThrow(/reserved/i);
  });

  it("merges packs, MCPs, exclusions, guardrails, and personalRules cleanly", () => {
    const base: UserConfig = {
      schemaVersion: 1,
      mode: "auto",
      packs: ["builtin:safe-git-github", "builtin:web-and-bugs"],
      mcps: [
        { name: "shared-mcp", transport: "http", url: "https://example.com/mcp" },
        { name: "hypervibe", transport: "npm", package: "@hypervibe/hypervibe", version: "latest" }
      ],
      personalRules: "Shared base rule.",
      profiles: {
        mac: {
          packs: ["builtin:code-search-verify"],
          mcps: [
            { name: "hypervibe", transport: "command", command: "node", args: ["/local/hv/mcp.js"] }
          ],
          personalRules: "Mac dev rule."
        },
        spark: {
          excludePacks: ["builtin:safe-git-github"],
          excludeMcps: ["shared-mcp", "fetch"],
          replacePersonalRules: true,
          personalRules: "Spark user-like rule."
        }
      }
    };

    const macRes = resolveEffectiveConfig(base, "mac");
    expect(macRes.config.packs).toEqual([
      "builtin:safe-git-github",
      "builtin:web-and-bugs",
      "builtin:code-search-verify"
    ]);
    expect(macRes.config.mcps?.map((m) => `${m.name}:${m.transport}`)).toEqual([
      "shared-mcp:http",
      "hypervibe:command"
    ]);
    expect(macRes.config.personalRules).toBe("Shared base rule.\n\nMac dev rule.");

    const sparkRes = resolveEffectiveConfig(base, "spark");
    expect(sparkRes.config.packs).toEqual(["builtin:web-and-bugs"]);
    expect(sparkRes.config.mcps?.map((m) => `${m.name}:${m.transport}`)).toEqual(["hypervibe:npm"]);
    expect(sparkRes.excludeMcps.has("fetch")).toBe(true);
    expect(sparkRes.config.personalRules).toBe("Spark user-like rule.");

    expect(() => resolveEffectiveConfig(base, "missing")).toThrow(/Available profiles: mac, spark/);
  });
});

describe("end-to-end profile lifecycle, lockfile preservation, and two-machine push/pull", () => {
  it("manages mac vs spark profiles from one repo without clobbering harnesses or lockfiles", async () => {
    const macHome = makeTempDir("vibepack-mac-");
    const sparkHome = makeTempDir("vibepack-spark-");
    const bareRemote = makeTempDir("vibepack-remote-");

    // Initialize a bare git repo + initial commit so push/pull work offline
    expect(runCommand("git", ["init", "--bare", bareRemote]).ok).toBe(true);
    const seedClone = makeTempDir("vibepack-seed-");
    expect(runCommand("git", ["clone", bareRemote, seedClone]).ok).toBe(true);
    runCommand("git", ["-C", seedClone, "config", "user.email", "test@example.com"]);
    runCommand("git", ["-C", seedClone, "config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(seedClone, "README.md"), "# sync repo\n");
    expect(runCommand("git", ["-C", seedClone, "add", "README.md"]).ok).toBe(true);
    expect(runCommand("git", ["-C", seedClone, "commit", "-m", "init"]).ok).toBe(true);
    expect(runCommand("git", ["-C", seedClone, "push", "-u", "origin", "HEAD"]).ok).toBe(true);

    const macPaths = seedHarnesses(macHome);
    const sparkPaths = seedHarnesses(sparkHome);
    const fakeWhich = (cmd: string) => `/usr/local/bin/${cmd}`;
    const fetcher = mockRegistry({
      "mcp-server-fetch": "2026.12.5",
      "@hypervibe/hypervibe": "0.1.53"
    });

    // Base config on Mac
    const baseConfig = createDefaultConfig(["builtin:safe-git-github", "builtin:web-and-bugs"]);
    baseConfig.personalRules = "Always keep answers concise.";
    saveUserConfig(macPaths, baseConfig);

    // Create & activate "mac" profile
    await runProfileCreate(macPaths, "mac", {
      description: "Dev Mac",
      use: true,
      fetcher,
      which: fakeWhich
    });
    expect(loadState(macPaths).activeProfile).toBe("mac");

    // Add local Hypervibe MCP to "mac" profile -> updates Mac harnesses immediately
    await runAddMcp(
      macPaths,
      { name: "hypervibe", transport: "command", command: "node", args: ["/Users/dave/projects/hypervibe/dist/mcp.js"] },
      { profile: "mac", fetcher, which: fakeWhich }
    );

    const agyMacMcp = JSON.parse(fs.readFileSync(macPaths.agy.mcpConfig, "utf8"));
    expect(agyMacMcp.mcpServers.hypervibe).toEqual({
      command: "node",
      args: ["/Users/dave/projects/hypervibe/dist/mcp.js"]
    });
    expect(agyMacMcp.mcpServers.fetch.args).toEqual(["mcp-server-fetch==2026.12.5"]);

    // Create "spark" profile and configure published @hypervibe/hypervibe MCP from Mac
    await runProfileCreate(macPaths, "spark", { description: "Spark user-like machine" });
    const sparkMcpOut = await runAddMcp(
      macPaths,
      { name: "hypervibe", transport: "npm", package: "@hypervibe/hypervibe", version: "latest" },
      { profile: "spark", fetcher, which: fakeWhich }
    );
    expect(sparkMcpOut).toContain("Pinned @hypervibe/hypervibe @ 0.1.53");
    expect(sparkMcpOut).toContain('Active profile is "mac"');

    // Mac harnesses MUST still point at local Hypervibe (untouched by --profile spark)
    const agyMacStillLocal = JSON.parse(fs.readFileSync(macPaths.agy.mcpConfig, "utf8"));
    expect(agyMacStillLocal.mcpServers.hypervibe.command).toBe("node");
    // Lockfile now carries BOTH fetch and @hypervibe/hypervibe pins!
    expect(loadLockfile(macPaths).mcps.hypervibe?.version).toBe("0.1.53");

    // Preview spark from Mac with --dry-run (does not change Mac's activeProfile or files)
    const drySpark = await runSync(macPaths, {
      profile: "spark",
      dryRun: true,
      fetcher,
      which: fakeWhich
    });
    expect(drySpark.activeProfile).toBe("spark");
    expect(drySpark.pinnedMcps.find((m) => m.name === "hypervibe")?.resolvedVersion).toBe("0.1.53");
    expect(loadState(macPaths).activeProfile).toBe("mac");

    // Re-syncing Mac preserves spark's lockfile entries
    await runSync(macPaths, { fetcher, which: fakeWhich });
    expect(loadLockfile(macPaths).mcps.hypervibe?.version).toBe("0.1.53");

    // Exclude a shared pack & add a profile-specific pack on spark, verify list output
    await runRemovePack(macPaths, "builtin:safe-git-github", { profile: "spark" });
    await runAddPack(macPaths, "builtin:code-search-verify", { profile: "spark" });
    expect(runProfileList(macPaths)).toContain("* mac (active)");
    expect(runList(macPaths, { profile: "spark" })).toContain("builtin:code-search-verify");
    expect(runList(macPaths, { profile: "spark" })).not.toContain("builtin:safe-git-github");

    // Push config (both profiles) + lockfile from Mac to bare remote
    const macRemoteCache = path.join(macPaths.cacheDir, "remote", "dave__my-vibepack");
    const pushOut = runPush(macPaths, "dave/my-vibepack", { cloneUrlOverride: bareRemote });
    // Configure git user in the cached remote clone if needed on CI/clean machines
    expect(pushOut).toContain("profiles: mac, spark");
    expect(fs.existsSync(path.join(macRemoteCache, "state.json"))).toBe(false);

    // On Spark: pulling with an invalid profile fails cleanly without saving config
    await expect(
      runPull(sparkPaths, "dave/my-vibepack", {
        profile: "nonexistent",
        cloneUrlOverride: bareRemote,
        fetcher,
        which: fakeWhich
      })
    ).rejects.toThrow(/Available profiles: mac, spark/);
    expect(loadUserConfig(sparkPaths)).toBeNull();

    // On Spark: pull and pin to "spark" profile
    const pullOut = await runPull(sparkPaths, "dave/my-vibepack", {
      profile: "spark",
      cloneUrlOverride: bareRemote,
      fetcher,
      which: fakeWhich
    });
    expect(pullOut).toContain("[profile: spark]");
    expect(loadState(sparkPaths).activeProfile).toBe("spark");

    // Spark gets pinned @hypervibe/hypervibe@0.1.53 across Agy, Claude, and Codex
    const agySparkMcp = JSON.parse(fs.readFileSync(sparkPaths.agy.mcpConfig, "utf8"));
    expect(agySparkMcp.mcpServers.hypervibe).toEqual({
      command: "npx",
      args: ["-y", "@hypervibe/hypervibe@0.1.53"]
    });
    const claudeSparkUser = JSON.parse(fs.readFileSync(sparkPaths.claude.userConfigJson, "utf8"));
    expect(claudeSparkUser.mcpServers.hypervibe.args).toEqual(["-y", "@hypervibe/hypervibe@0.1.53"]);
    const codexSparkToml = fs.readFileSync(sparkPaths.codex.configToml, "utf8");
    expect(parseCodexMcpServer(codexSparkToml, "hypervibe")).toEqual({
      command: "npx",
      args: ["-y", "@hypervibe/hypervibe@0.1.53"]
    });

    // Doctor passes cleanly on BOTH Mac (mac profile) and Spark (spark profile)
    const macDoc = await runDoctor(macPaths, { which: fakeWhich, skipCrossReviewModelCheck: true });
    expect(macDoc.failed).toBe(0);
    const sparkDoc = await runDoctor(sparkPaths, { which: fakeWhich, skipCrossReviewModelCheck: true });
    expect(sparkDoc.failed).toBe(0);

    // Subsequent shared update pushed from Mac -> pulled on Spark without --profile keeps Spark on "spark"
    const updatedMacCfg = loadUserConfig(macPaths)!;
    updatedMacCfg.personalRules = "Updated shared rule for every machine.";
    saveUserConfig(macPaths, updatedMacCfg);
    runPush(macPaths, "dave/my-vibepack", { cloneUrlOverride: bareRemote });

    await runPull(sparkPaths, undefined, {
      cloneUrlOverride: bareRemote,
      fetcher,
      which: fakeWhich
    });
    expect(loadState(sparkPaths).activeProfile).toBe("spark");
    expect(fs.readFileSync(sparkPaths.codex.agentsMd, "utf8")).toContain(
      "Updated shared rule for every machine."
    );
    expect(fs.readFileSync(sparkPaths.agy.agentsMd, "utf8")).toContain(
      "Updated shared rule for every machine."
    );
    expect(fs.readFileSync(sparkPaths.claude.claudeMd, "utf8")).toContain(
      "Updated shared rule for every machine."
    );
    // Spark excluded safe-git-github and added code-search-verify
    expect(fs.readFileSync(sparkPaths.codex.managedRulesFile, "utf8")).toContain('pattern=["find", "-delete"]');
    expect(fs.readFileSync(sparkPaths.codex.managedRulesFile, "utf8")).not.toContain('pattern=["git", "push"');
    // Spark still has published @hypervibe/hypervibe (not Mac's local command)
    expect(
      JSON.parse(fs.readFileSync(sparkPaths.agy.mcpConfig, "utf8")).mcpServers.hypervibe.command
    ).toBe("npx");

    // Removing MCP in profile excludes pack MCP cleanly, and removing active profile reverts to default
    await runRemoveMcp(sparkPaths, "fetch", { profile: "spark" });
    expect(
      JSON.parse(fs.readFileSync(sparkPaths.agy.mcpConfig, "utf8")).mcpServers.fetch
    ).toBeUndefined();

    await runProfileUse(sparkPaths, "default", { fetcher, which: fakeWhich });
    expect(loadState(sparkPaths).activeProfile).toBeUndefined();
    expect(
      JSON.parse(fs.readFileSync(sparkPaths.agy.mcpConfig, "utf8")).mcpServers.fetch
    ).toBeDefined();

    await runProfileUse(sparkPaths, "mac", { fetcher, which: fakeWhich });
    await runProfileRemove(sparkPaths, "mac", { fetcher, which: fakeWhich });
    expect(loadState(sparkPaths).activeProfile).toBeUndefined();
    expect(loadUserConfig(sparkPaths)?.profiles?.mac).toBeUndefined();
  });
});
