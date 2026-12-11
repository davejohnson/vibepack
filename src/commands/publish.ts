import fs from "node:fs";
import path from "node:path";
import { isSafeFolderName, loadPackFromDir, SAFE_FOLDER_NAME_RULE } from "../packs/loader.js";
import { listBuiltinPacks } from "../packs/builtins.js";
import { describePackContents, type PackContentLine } from "../packs/describe.js";
import { runCommand, type ExecResult } from "../utils/exec.js";
import { STARTER_GUIDANCE, STARTER_RULE_MARKER, STARTER_SKILL } from "./new.js";

export const LISTING_REPO = "davejohnson/vibepack";

type Run = (cmd: string, args: string[], options?: { cwd?: string }) => ExecResult;

export interface PublishReport {
  name: string;
  version: string;
  description?: string;
  contents: PackContentLine[];
  /** owner/repo on GitHub, when the pack's origin remote points there */
  repo?: string;
  followCommand?: string;
  /** Prefilled request to list the pack on vibepack.dev; only set when nothing blocks sharing */
  listingUrl?: string;
  /** Things that stop other people following the pack */
  problems: string[];
  /** Things worth knowing that do not stop sharing */
  notes: string[];
}

export function parseGithubRemote(url: string): string | undefined {
  const m = url.trim().match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** Why followers could not get an included pack, or undefined when they can. Reads only local files. */
function includeProblem(entry: string, packDir: string, repoTop: string): string | undefined {
  if (entry.startsWith("builtin:")) {
    return listBuiltinPacks().some((b) => `builtin:${b.name}` === entry) ? undefined : "but there is no built-in pack of that name.";
  }
  if (!(entry.startsWith("./") || entry.startsWith("../"))) {
    return "which is not allowed. A pack can include built-in packs and packs in this repository by a path starting ./ or ../. Tell followers to add anything else themselves.";
  }
  const target = path.resolve(packDir, entry);
  if (!fs.existsSync(target)) return "but that folder does not exist.";
  const real = fs.realpathSync(target);
  if (real !== repoTop && !real.startsWith(repoTop + path.sep)) {
    return "which followers cannot get because it is outside this repository.";
  }
  if (real === packDir) return "which is this pack itself.";
  if (!fs.statSync(real).isDirectory()) return "which is a file, not a pack folder.";
  const inRepo = path.relative(repoTop, real).split(path.sep).filter(Boolean);
  if (!inRepo.every(isSafeFolderName)) return `but its folder name is not usable. ${SAFE_FOLDER_NAME_RULE}`;
  try {
    loadPackFromDir(real, "local:.", { repoDir: repoTop });
  } catch (error) {
    return `which followers could not load. ${error instanceof Error ? error.message : String(error)}`;
  }
  return undefined;
}

/**
 * Checks a pack's includes and, through them, its neighbours' includes, the way a
 * follower's machine will load them. Reads only local files.
 */
function includeProblems(packDir: string, repoTop: string, chain: string[] = [], checked = new Set<string>()): string[] {
  const label = (dir: string): string => path.relative(repoTop, dir).split(path.sep).join("/") || "the pack at the top of the repository";
  if (chain.includes(packDir)) {
    return [`Its includes go round in a loop: ${[...chain, packDir].map(label).join(" -> ")}. Followers could not add it.`];
  }
  if (checked.has(packDir)) return [];
  checked.add(packDir);
  let includes: string[];
  try {
    includes = loadPackFromDir(packDir, "local:.").manifest.includes ?? [];
  } catch {
    return [];
  }
  const who = chain.length === 0 ? "It" : `Its included pack ${label(packDir)}`;
  const problems: string[] = [];
  for (const entry of includes) {
    const problem = includeProblem(entry, packDir, repoTop);
    if (problem) {
      problems.push(`${who} includes "${entry}", ${problem}`);
    } else if (!entry.startsWith("builtin:")) {
      problems.push(...includeProblems(fs.realpathSync(path.resolve(packDir, entry)), repoTop, [...chain, packDir], checked));
    }
  }
  return problems;
}

/**
 * Checks that the pack in `dir` can be followed by other people and works out
 * how. Read-only: it changes nothing locally and sends nothing anywhere.
 */
export function runPublish(dir: string, options?: { run?: Run }): PublishReport {
  const run: Run = options?.run ?? runCommand;
  const absDir = fs.realpathSync(path.resolve(dir));
  const pack = loadPackFromDir(absDir, "local:.");
  const hasManifest = fs.existsSync(path.join(absDir, "vibepack.json"));

  const report: PublishReport = {
    name: pack.manifest.name,
    version: pack.manifest.version,
    description: hasManifest ? pack.manifest.description : undefined,
    contents: describePackContents(pack),
    problems: [],
    notes: []
  };

  if (report.contents.length === 0) {
    report.problems.push("This pack is empty. Add a skills folder, a guidance folder or a vibepack.json first.");
  }
  const starterLeft =
    pack.skills.some((s) => s.name === STARTER_SKILL) ||
    pack.guidance.some((g) => g.relativePath === STARTER_GUIDANCE) ||
    pack.rules.some((r) => r.content.includes(STARTER_RULE_MARKER));
  if (starterLeft) {
    report.problems.push(
      "The starter examples from `vibepack new` are still here. Replace or delete the example rule, skill and guidance so followers do not get placeholders."
    );
  }
  if (!hasManifest) {
    report.notes.push(
      "No vibepack.json, which is fine for skills and guidance. Add one to set a name, version and description, or to include rules, MCP servers or permissions."
    );
  }

  const top = run("git", ["-C", absDir, "rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    report.problems.push("This folder is not a git repository. A pack is shared as a GitHub repository.");
    return report;
  }
  const repoTop = fs.realpathSync(top.stdout);
  const subpath = path.relative(repoTop, absDir).split(path.sep).join("/");
  if (subpath && !subpath.split("/").every(isSafeFolderName)) {
    report.problems.push(`The pack's folder is "${subpath}". ${SAFE_FOLDER_NAME_RULE} Rename the folder.`);
  }
  try {
    loadPackFromDir(absDir, "local:.", { repoDir: repoTop });
  } catch (error) {
    report.problems.push(`Followers could not load it. ${error instanceof Error ? error.message : String(error)}`);
  }
  report.problems.push(...includeProblems(absDir, repoTop));

  const remote = run("git", ["-C", absDir, "remote", "get-url", "origin"]);
  const repo = remote.ok ? parseGithubRemote(remote.stdout) : undefined;
  if (!repo) {
    report.problems.push(
      remote.ok
        ? `The origin remote (${remote.stdout}) is not on GitHub. Packs are followed from GitHub.`
        : "This repository has no origin remote. Push it to GitHub first."
    );
    return report;
  }
  report.repo = repo;

  const dirty = run("git", ["-C", absDir, "status", "--porcelain"]);
  if (dirty.ok && dirty.stdout) {
    report.notes.push("You have uncommitted changes. Followers only get what is committed and pushed.");
  }
  const ahead = run("git", ["-C", absDir, "rev-list", "--count", "@{upstream}..HEAD"]);
  if (!ahead.ok) {
    report.notes.push("This branch has not been pushed yet. Followers only get what is pushed.");
  } else if (ahead.stdout !== "0") {
    report.notes.push(`${ahead.stdout} commit(s) are not pushed yet. Followers only get what is pushed.`);
  }

  let isPublic: boolean | undefined;
  const visibility = run("gh", ["repo", "view", repo, "--json", "visibility", "--jq", ".visibility"]);
  if (visibility.ok && visibility.stdout) {
    isPublic = visibility.stdout.toUpperCase() === "PUBLIC";
    if (!isPublic) {
      report.notes.push(
        "The repository is private. People you have given access can follow it, but it cannot be listed on vibepack.dev."
      );
    }
  } else {
    report.notes.push("Could not check whether the repository is public (the gh command was unavailable or refused).");
  }

  if (report.problems.length === 0) {
    report.followCommand = `npx vibepack add gh:${repo}${subpath ? `/${subpath}` : ""}`;
    if (isPublic !== false) {
      const body = [
        `Please list this pack on vibepack.dev.`,
        ``,
        `Repository: https://github.com/${repo}`,
        `Follow line: ${report.followCommand}`,
        ``,
        `What it installs:`,
        ...report.contents.map((c) => `- ${c.label}: ${c.detail}`)
      ].join("\n");
      report.listingUrl = `https://github.com/${LISTING_REPO}/issues/new?${new URLSearchParams({
        title: `List pack: ${repo}${subpath ? `/${subpath}` : ""}`,
        body
      }).toString()}`;
    }
  }
  return report;
}

export function formatPublishReport(report: PublishReport): string {
  const out: string[] = [];
  out.push(report.version === "local" ? report.name : `${report.name} ${report.version}`);
  if (report.description) out.push(report.description);
  out.push("");
  out.push("What followers get:");
  if (report.contents.length === 0) out.push("  Nothing yet.");
  const width = Math.max(0, ...report.contents.map((c) => c.label.length));
  for (const c of report.contents) out.push(`  ${c.label.padEnd(width)}  ${c.detail}`);

  if (report.problems.length) {
    out.push("", "Fix before sharing:");
    for (const p of report.problems) out.push(`  - ${p}`);
  }
  if (report.notes.length) {
    out.push("", "Worth knowing:");
    for (const n of report.notes) out.push(`  - ${n}`);
  }
  if (report.followCommand) {
    out.push("", "Anyone can follow this pack with:", `  ${report.followCommand}`);
  }
  if (report.listingUrl) {
    out.push("", "To ask for it to be listed on vibepack.dev, open:", `  ${report.listingUrl}`);
  }
  if (!report.problems.length) {
    out.push("", "Nothing was changed or sent.");
  }
  return out.join("\n");
}
