import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadBuiltinPack } from "../src/packs/builtins.js";

function wrapper(): string {
  const skill = loadBuiltinPack("headless-browser").skills.find((s) => s.name === "headless-browser");
  if (!skill) throw new Error("headless-browser skill missing from its pack");
  return path.join(skill.sourceDir, "scripts", "browser.sh");
}

function run(binDir: string, args: string[]) {
  return spawnSync("/bin/bash", [wrapper(), ...args], {
    encoding: "utf8",
    env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: os.homedir(), TMPDIR: os.tmpdir() }
  });
}

describe("headless-browser skill", () => {
  it("says how to install the browser tool when it is missing", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "vp-nobrowser-"));
    const result = run(empty, ["open", "http://127.0.0.1"]);

    expect(result.status).toBe(127);
    expect(result.stderr).toContain("npm install -g @playwright/cli");
  });

  it("passes the command through and keeps session files in the temp folder on Linux", () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "vp-browser-"));
    fs.writeFileSync(
      path.join(bin, "playwright-cli"),
      '#!/bin/bash\necho "args=$*"\necho "cache=${XDG_CACHE_HOME:-}"\necho "browsers=${PLAYWRIGHT_BROWSERS_PATH:-}"\n',
      { mode: 0o755 }
    );
    const result = run(bin, ["screenshot", "--filename=a b.png"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("args=screenshot --filename=a b.png");
    if (process.platform === "linux") {
      expect(result.stdout).toContain(`cache=${path.join(os.tmpdir(), `playwright-cli-${process.getuid?.()}`, "cache")}`);
      expect(result.stdout).toContain(`browsers=${path.join(os.homedir(), ".cache", "ms-playwright")}`);
    } else {
      expect(result.stdout).toContain("cache=\n");
    }
  });
});
