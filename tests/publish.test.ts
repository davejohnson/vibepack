import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatPublishReport, parseGithubRemote, runPublish } from "../src/commands/publish.js";
import { runCommand, type ExecResult } from "../src/utils/exec.js";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vibepack-publish-"));
  made.push(d);
  return d;
}

function git(cwd: string, ...args: string[]): void {
  const res = runCommand("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  if (!res.ok) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
}

/** A real git repository holding a one-skill pack, with a real pushed upstream. */
function makePackRepo(remoteUrl = "git@github.com:someone/my-pack.git"): string {
  const upstream = tempDir();
  runCommand("git", ["init", "--quiet", "--bare", upstream]);
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "skills", "tidy"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "tidy", "SKILL.md"), "---\nname: tidy\ndescription: x\n---\n");
  git(dir, "init", "--quiet", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "pack");
  git(dir, "remote", "add", "origin", upstream);
  git(dir, "push", "--quiet", "-u", "origin", "main");
  // Point origin at GitHub for the report while keeping the pushed upstream branch.
  git(dir, "remote", "set-url", "origin", remoteUrl);
  return dir;
}

/** Real git, with the gh visibility lookup answered by the test. */
function runWithVisibility(visibility: string | null) {
  return (cmd: string, args: string[], options?: { cwd?: string }): ExecResult => {
    if (cmd === "gh") {
      return visibility === null
        ? { ok: false, status: 1, stdout: "", stderr: "gh: not found" }
        : { ok: true, status: 0, stdout: visibility, stderr: "" };
    }
    return runCommand(cmd, args, options);
  };
}

describe("vibepack publish", () => {
  it("reads owner/repo from ssh and https GitHub remotes only", () => {
    expect(parseGithubRemote("git@github.com:someone/my-pack.git")).toBe("someone/my-pack");
    expect(parseGithubRemote("https://github.com/someone/my.pack")).toBe("someone/my.pack");
    expect(parseGithubRemote("https://gitlab.com/someone/my-pack.git")).toBeUndefined();
  });

  it("gives a follow line and a listing request for a pushed public pack", () => {
    const report = runPublish(makePackRepo(), { run: runWithVisibility("PUBLIC") });
    expect(report.problems).toEqual([]);
    expect(report.contents).toEqual([{ label: "Skills", detail: "tidy" }]);
    expect(report.followCommand).toBe("npx vibepack add gh:someone/my-pack");
    const url = new URL(report.listingUrl!);
    expect(url.pathname).toBe("/davejohnson/vibepack/issues/new");
    expect(url.searchParams.get("title")).toBe("List pack: someone/my-pack");
    expect(url.searchParams.get("body")).toContain("- Skills: tidy");
    expect(formatPublishReport(report)).toContain("Nothing was changed or sent.");
  });

  it("lets a private pack be followed but not listed", () => {
    const report = runPublish(makePackRepo(), { run: runWithVisibility("PRIVATE") });
    expect(report.problems).toEqual([]);
    expect(report.followCommand).toBeDefined();
    expect(report.listingUrl).toBeUndefined();
    expect(report.notes.join(" ")).toContain("private");
  });

  it("says so when it cannot check visibility, and warns about unpushed work", () => {
    const dir = makePackRepo();
    fs.writeFileSync(path.join(dir, "skills", "tidy", "notes.md"), "draft");
    const report = runPublish(dir, { run: runWithVisibility(null) });
    const notes = report.notes.join(" ");
    expect(notes).toContain("Could not check");
    expect(notes).toContain("uncommitted");
    expect(report.listingUrl).toBeDefined();
  });

  it("blocks a pack that is not on GitHub, and names the folder of one nested in a repository", () => {
    const elsewhere = runPublish(makePackRepo("https://gitlab.com/someone/my-pack.git"), {
      run: runWithVisibility("PUBLIC")
    });
    expect(elsewhere.problems.join(" ")).toContain("not on GitHub");
    expect(elsewhere.followCommand).toBeUndefined();

    const repo = makePackRepo();
    const nested = path.join(repo, "inner");
    fs.mkdirSync(path.join(nested, "guidance"), { recursive: true });
    fs.writeFileSync(path.join(nested, "guidance", "a.md"), "a");
    const report = runPublish(nested, { run: runWithVisibility("PUBLIC") });
    expect(report.problems).toEqual([]);
    expect(report.followCommand).toMatch(/^npx vibepack add gh:[^/]+\/[^/]+\/inner$/);
  });

  it("refuses a folder with nothing in it", () => {
    expect(() => runPublish(tempDir(), { run: runWithVisibility("PUBLIC") })).toThrow(/neither vibepack.json/);
  });
});
