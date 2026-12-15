import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runNew } from "../src/commands/new.js";
import { runPublish } from "../src/commands/publish.js";
import { loadPackFromDir } from "../src/packs/loader.js";
import { loadBuiltinPack } from "../src/packs/builtins.js";
import { describePackContents } from "../src/packs/describe.js";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vibepack-new-"));
  made.push(d);
  return d;
}

describe("vibepack new", () => {
  it("creates a starter pack that loads with one rule, one skill and one guidance file", () => {
    const result = runNew("my-pack", { cwd: tempDir() });
    expect(result.files).toEqual([
      "README.md",
      "guidance/example.md",
      "rules.md",
      "skills/example-skill/SKILL.md",
      "vibepack.json"
    ]);
    const pack = loadPackFromDir(result.dir, "local:.");
    expect(pack.manifest.name).toBe("my-pack");
    expect(pack.manifest.version).toBe("0.1.0");
    expect(pack.rules).toHaveLength(1);
    expect(pack.skills.map((s) => s.name)).toEqual(["example-skill"]);
    expect(pack.guidance.map((g) => g.relativePath)).toEqual(["example.md"]);
    expect(result.gitInitialized).toBe(true);
  });

  it("keeps the manifest example in the starter readme valid JSON", () => {
    const result = runNew("my-pack", { cwd: tempDir() });
    const readme = fs.readFileSync(path.join(result.dir, "README.md"), "utf8");
    const example = readme.match(/```json\n([\s\S]*?)```/)![1];
    expect(Object.keys(JSON.parse(example))).toEqual(["mcps", "guardrails", "prerequisites"]);
  });

  it("refuses bad names and folders that already hold something", () => {
    const cwd = tempDir();
    expect(() => runNew("My Pack", { cwd })).toThrow(/not a usable pack name/);
    expect(() => runNew("../escape", { cwd })).toThrow(/not a usable pack name/);
    runNew("taken", { cwd });
    expect(() => runNew("taken", { cwd })).toThrow(/already exists/);
  });

  it("copies an existing pack into an editable one that installs the same things", () => {
    for (const builtin of ["web-and-bugs", "working-agreements", "cross-review", "headless-browser"]) {
      const source = loadBuiltinPack(builtin);
      const result = runNew("mine", { cwd: tempDir(), from: source });
      const copy = loadPackFromDir(result.dir, "local:.");

      expect(result.basedOn).toBe(`builtin:${builtin}`);
      expect(copy.manifest.name).toBe("mine");
      expect(describePackContents(copy)).toEqual(describePackContents(source));
      expect(copy.rules.map((r) => r.content)).toEqual(source.rules.map((r) => r.content.trim()));
      expect(copy.mcps).toEqual(source.mcps);
      expect(copy.guardrails).toEqual(source.guardrails);
      expect(fs.readFileSync(path.join(result.dir, "README.md"), "utf8")).toContain(`builtin:${builtin}`);
      // A copy of a real pack has no placeholders, so nothing about starters blocks publishing.
      expect(runPublish(result.dir).problems.join(" ")).not.toContain("starter examples");
    }
  });

  it("stops an untouched starter from being published, and clears once the examples are replaced", () => {
    const { dir } = runNew("my-pack", { cwd: tempDir() });
    expect(runPublish(dir).problems.join(" ")).toContain("starter examples");

    fs.rmSync(path.join(dir, "guidance"), { recursive: true });
    fs.renameSync(path.join(dir, "skills", "example-skill"), path.join(dir, "skills", "tidy"));
    fs.writeFileSync(path.join(dir, "rules.md"), "Run the tests before saying a change works.\n");
    expect(runPublish(dir).problems.join(" ")).not.toContain("starter examples");
  });
});
