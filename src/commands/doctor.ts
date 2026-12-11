import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { VibepackPaths } from "../paths.js";
import { loadLockfile, loadState, loadUserConfig } from "../config.js";
import { loadPacks } from "../packs/loader.js";
import { composeVibe } from "../packs/composer.js";
import { resolveActiveProfile, resolveEffectiveConfig } from "../profiles.js";
import { resolveMcps } from "../mcp/resolver.js";
import { detectHarnesses } from "../harnesses/detect.js";
import { checkAgy, type DoctorCheckResult } from "../harnesses/agy.js";
import { checkClaude } from "../harnesses/claude.js";
import { checkCodex } from "../harnesses/codex.js";
import { runCommand, whichCommand } from "../utils/exec.js";

export interface DoctorSection {
  title: string;
  checks: DoctorCheckResult[];
}

export interface DoctorReport {
  sections: DoctorSection[];
  passed: number;
  warned: number;
  failed: number;
}

export async function runDoctor(
  paths: VibepackPaths,
  options?: {
    which?: (cmd: string, envPath?: string) => string | null;
    env?: NodeJS.ProcessEnv;
    skipCrossReviewModelCheck?: boolean;
    profile?: string | null;
  }
): Promise<DoctorReport> {
  const findBin = options?.which ?? whichCommand;
  const env = options?.env ?? process.env;
  const sections: DoctorSection[] = [];

  const rawConfig = loadUserConfig(paths);
  if (!rawConfig) {
    return {
      sections: [
        {
          title: "Config",
          checks: [
            {
              status: "fail",
              message: `No vibepack config found at ${paths.configFile} (run \`npx vibepack init\`)`
            }
          ]
        }
      ],
      passed: 0,
      warned: 0,
      failed: 1
    };
  }

  const state = loadState(paths);
  let activeProfile: string | undefined;
  let config = rawConfig;
  let excludeMcps = new Set<string>();
  let excludePacks = new Set<string>();
  try {
    activeProfile = resolveActiveProfile(options?.profile, state.activeProfile);
    const resolved = resolveEffectiveConfig(rawConfig, activeProfile);
    config = resolved.config;
    excludeMcps = resolved.excludeMcps;
    excludePacks = resolved.excludePacks;
  } catch (err) {
    return {
      sections: [
        {
          title: "Profile",
          checks: [{ status: "fail", message: (err as Error).message }]
        }
      ],
      passed: 0,
      warned: 0,
      failed: 1
    };
  }

  if (activeProfile) {
    sections.push({
      title: "Profile",
      checks: [{ status: "pass", message: `active profile "${activeProfile}"` }]
    });
  }

  const lock = loadLockfile(paths);
  const packs = loadPacks(config.packs, {
    homeDir: paths.homeDir,
    packsCacheDir: paths.packsCacheDir,
    lockfile: lock,
    exclude: excludePacks
  });
  const vibe = composeVibe(config, packs, { excludeMcps });
  const mcpResolution = await resolveMcps(vibe.mcps, lock, { offline: true });

  // 1. Prerequisites
  const prereqChecks: DoctorCheckResult[] = [];
  for (const prereq of vibe.prerequisites) {
    const resolved = findBin(prereq.cmd);
    if (resolved) {
      prereqChecks.push({ status: "pass", message: `${prereq.cmd} -> ${resolved}` });
      if (prereq.checkNonLoginPath) {
        const nonLoginPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
        if (findBin(prereq.cmd, nonLoginPath)) {
          prereqChecks.push({ status: "pass", message: `${prereq.cmd} is visible on standard non-login PATH` });
        } else {
          prereqChecks.push({
            status: "warn",
            message: `${prereq.cmd} is not in /opt/homebrew/bin or /usr/local/bin; non-login MCP hosts may not find it`
          });
        }
      }
    } else {
      const hint =
        process.platform === "darwin" ? prereq.installHint?.macos : prereq.installHint?.linux;
      const suffix = hint ? ` (install: ${hint})` : "";
      prereqChecks.push({
        status: prereq.required ? "fail" : "warn",
        message: `${prereq.cmd} not found on PATH${suffix}`
      });
    }
  }
  if (prereqChecks.length > 0) {
    sections.push({ title: "Prerequisites", checks: prereqChecks });
  }

  // 2. MCP environment variables (checks presence only, never logs values)
  const envChecks: DoctorCheckResult[] = [];
  for (const mcp of mcpResolution.pinned) {
    for (const varName of mcp.envVars ?? []) {
      if (env[varName]) {
        envChecks.push({ status: "pass", message: `MCP "${mcp.name}" env ${varName} is set` });
      } else {
        envChecks.push({
          status: "warn",
          message: `MCP "${mcp.name}" requires env var ${varName} (currently unset)`
        });
      }
    }
  }
  if (envChecks.length > 0) {
    sections.push({ title: "MCP Environment", checks: envChecks });
  }

  // 3. GitHub Auth (if gh is present)
  if (findBin("gh")) {
    const ghRes = runCommand("gh", ["auth", "status"]);
    sections.push({
      title: "GitHub Auth",
      checks: [
        ghRes.ok
          ? { status: "pass", message: "gh auth status succeeded" }
          : { status: "warn", message: "gh is not authenticated (run `gh auth login`)" }
      ]
    });
  }

  // 4. Shared ~/.agents layer
  const sharedChecks: DoctorCheckResult[] = [];
  for (const g of vibe.guidance) {
    const dst = path.join(paths.sharedGuidanceDir, g.relativePath);
    if (fs.existsSync(dst)) {
      sharedChecks.push({ status: "pass", message: `guidance ${g.relativePath} present` });
    } else {
      sharedChecks.push({ status: "fail", message: `guidance ${g.relativePath} missing (run \`npx vibepack sync\`)` });
    }
  }
  for (const s of vibe.skills) {
    const dst = path.join(paths.sharedSkillsDir, s.name);
    if (fs.existsSync(dst)) {
      sharedChecks.push({ status: "pass", message: `shared skill ${s.name} linked` });
    } else {
      sharedChecks.push({ status: "fail", message: `shared skill ${s.name} missing (run \`npx vibepack sync\`)` });
    }
  }
  if (sharedChecks.length > 0) {
    sections.push({ title: "Shared (~/.agents)", checks: sharedChecks });
  }

  // 5. Harnesses
  const detections = detectHarnesses(paths, {
    which: (cmd) => findBin(cmd),
    filter: config.harnesses
  });
  for (const det of detections) {
    if (!det.installed) {
      sections.push({
        title: det.id,
        checks: [{ status: "pass", message: `${det.id} not installed (skipped)` }]
      });
      continue;
    }
    if (det.id === "agy") {
      const checks = checkAgy(paths, vibe, mcpResolution.pinned);
      if (os.platform() === "linux" && findBin("unshare")) {
        const res = runCommand("unshare", ["--user", "true"]);
        checks.push(
          res.ok
            ? { status: "pass", message: "Linux unprivileged user namespaces available (supports agy auto mode)" }
            : { status: "warn", message: "Linux unprivileged user namespaces blocked; agy auto mode may fail" }
        );
      }
      sections.push({ title: "Antigravity (agy)", checks });
    } else if (det.id === "claude") {
      sections.push({ title: "Claude Code", checks: checkClaude(paths, vibe, mcpResolution.pinned) });
    } else if (det.id === "codex") {
      sections.push({ title: "Codex", checks: checkCodex(paths, vibe, mcpResolution.pinned) });
    }
  }

  // 6. Cross-review live model check (when cross-review skill is installed)
  const peerReviewScript = path.join(paths.sharedSkillsDir, "cross-review", "scripts", "peer-review.sh");
  if (!options?.skipCrossReviewModelCheck && fs.existsSync(peerReviewScript)) {
    const modelRes = runCommand(peerReviewScript, ["--check-models"], { timeoutMs: 20_000 });
    if (modelRes.ok) {
      sections.push({
        title: "Cross-review models",
        checks: [{ status: "pass", message: "review level models are all offered by the installed CLIs" }]
      });
    } else {
      const combined = [modelRes.stdout, modelRes.stderr].filter(Boolean).join("\n");
      const warnLines = combined
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("outdated:") || l.startsWith("aging:"));
      sections.push({
        title: "Cross-review models",
        checks:
          warnLines.length > 0
            ? warnLines.map((line) => ({
                status: "warn" as const,
                message: `${line} (see: peer-review.sh --list-models)`
              }))
            : [
                {
                  status: "warn",
                  message: `could not verify cross-review models (${combined.split("\n")[0] || "non-zero exit"})`
                }
              ]
      });
    }
  }

  let passed = 0;
  let warned = 0;
  let failed = 0;
  for (const sec of sections) {
    for (const c of sec.checks) {
      if (c.status === "pass") passed += 1;
      else if (c.status === "warn") warned += 1;
      else failed += 1;
    }
  }

  return { sections, passed, warned, failed };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  for (const sec of report.sections) {
    lines.push(`=== ${sec.title} ===`);
    for (const c of sec.checks) {
      const tag = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : "[FAIL]";
      lines.push(`${tag} ${c.message}`);
    }
    lines.push("");
  }
  lines.push(`Summary: ${report.passed} passed, ${report.warned} warning(s), ${report.failed} failed`);
  return lines.join("\n");
}
