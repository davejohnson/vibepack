#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolvePaths } from "./paths.js";
import type { HarnessId, McpSpec } from "./types.js";
import { runInit } from "./commands/init.js";
import { formatSyncReport, runSync } from "./commands/sync.js";
import { formatDoctorReport, runDoctor } from "./commands/doctor.js";
import { runAddMcp, runAddPack, runList, runRemoveMcp, runRemovePack } from "./commands/manage.js";
import { runPull, runPush } from "./commands/remote.js";

const HELP = `vibepack — portable vibe packs, version-pinned MCPs, and auto-mode guardrails
for Antigravity (agy), Claude Code, and Codex.

Usage:
  npx vibepack <command> [options]

Commands:
  init                      Create ~/.config/vibepack/config.json and sync
    --pack <ref>            Pack to include (repeatable; defaults to 3 starter packs)
    --remote <owner/repo>   Private GitHub repo for multi-machine push/pull
    --dry-run               Preview changes without writing harness configs
    --no-sync               Only write config.json without syncing
    --force                 Overwrite existing config.json

  add <pack>                Add a pack (builtin:<name>, local:<path>, or gh:owner/repo)
  remove <pack>             Remove a pack and prune its managed rules/skills/MCPs

  mcp add <name>            Add a version-pinned MCP server synced across all harnesses
    --npm <package>         npm package (pinned via npx -y <pkg>@<version>)
    --pypi <package>        PyPI package (pinned via uvx <pkg>==<version>)
    --url <url>             Remote HTTP MCP endpoint
    --cmd <command>         Local executable command
    --version <ver>         Exact version or "latest" (default: latest, locked in lockfile)
    --arg <value>           Extra argument (repeatable)
    --env-var <NAME>        Required environment variable name (repeatable; never stores secret)
    --harness <id>          Restrict to harness: agy, claude, codex (repeatable)
    --all                   Force install even if a harness has a native equivalent
  mcp remove <name>         Remove a user MCP server from all harnesses

  sync                      Compile active packs & pinned MCPs into all installed harnesses
    --dry-run               Preview changes without modifying harness configs
    --offline               Skip registry lookups and use lockfile versions

  update                    Check GitHub packs and npm/PyPI MCPs for updates, pin, and sync
    --dry-run               Preview available updates without writing

  doctor                    Verify prerequisites, auto mode, guardrails, skills, and MCP pins
  list                      Show detected harnesses, active packs, and pinned MCP servers

  push [owner/repo]         Push config.json + lockfile to your private sync repo
  pull [owner/repo]         Pull config.json + lockfile and sync this machine
`;

function collectMultiFlag(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) {
      values.push(args[i + 1]);
      i++;
    } else if (args[i].startsWith(`${flag}=`)) {
      values.push(args[i].slice(flag.length + 1));
    }
  }
  return values;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    console.log(HELP);
    return;
  }

  const paths = resolvePaths();
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (cmd === "init") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        pack: { type: "string", multiple: true },
        remote: { type: "string" },
        force: { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const out = await runInit(paths, {
      packs: parsed.values.pack,
      remoteRepo: parsed.values.remote,
      force: parsed.values.force,
      noSync: parsed.values["no-sync"],
      dryRun: parsed.values["dry-run"],
      offline: parsed.values.offline
    });
    console.log(out);
    return;
  }

  if (cmd === "add") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const target = parsed.positionals[0];
    if (!target) {
      throw new Error("Usage: npx vibepack add <pack>");
    }
    const out = await runAddPack(paths, target, {
      dryRun: parsed.values["dry-run"],
      noSync: parsed.values["no-sync"],
      offline: parsed.values.offline
    });
    console.log(out);
    return;
  }

  if (cmd === "remove" || cmd === "rm") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const target = parsed.positionals[0];
    if (!target) {
      throw new Error("Usage: npx vibepack remove <pack>");
    }
    const out = await runRemovePack(paths, target, {
      dryRun: parsed.values["dry-run"],
      noSync: parsed.values["no-sync"],
      offline: parsed.values.offline
    });
    console.log(out);
    return;
  }

  if (cmd === "mcp") {
    const sub = rest[0];
    const subRest = rest.slice(1);
    if (sub === "add") {
      const parsed = parseArgs({
        args: subRest,
        allowPositionals: true,
        options: {
          npm: { type: "string" },
          pypi: { type: "string" },
          url: { type: "string" },
          cmd: { type: "string" },
          version: { type: "string" },
          arg: { type: "string", multiple: true },
          "env-var": { type: "string", multiple: true },
          harness: { type: "string", multiple: true },
          all: { type: "boolean", default: false },
          "dry-run": { type: "boolean", default: false },
          "no-sync": { type: "boolean", default: false },
          offline: { type: "boolean", default: false }
        }
      });
      const name = parsed.positionals[0];
      if (!name) {
        throw new Error("Usage: npx vibepack mcp add <name> --npm <pkg> | --pypi <pkg> | --url <url> | --cmd <cmd>");
      }

      let spec: McpSpec;
      const args = parsed.values.arg ?? collectMultiFlag(subRest, "--arg");
      const envVars = parsed.values["env-var"] ?? collectMultiFlag(subRest, "--env-var");
      const harnesses = (parsed.values.harness ?? []) as HarnessId[];

      if (parsed.values.npm) {
        spec = {
          name,
          transport: "npm",
          package: parsed.values.npm,
          version: parsed.values.version ?? "latest",
          args: args.length ? args : undefined,
          envVars: envVars.length ? envVars : undefined,
          harnesses: harnesses.length ? harnesses : undefined,
          forceAll: parsed.values.all || undefined
        };
      } else if (parsed.values.pypi) {
        spec = {
          name,
          transport: "pypi",
          package: parsed.values.pypi,
          version: parsed.values.version ?? "latest",
          args: args.length ? args : undefined,
          envVars: envVars.length ? envVars : undefined,
          harnesses: harnesses.length ? harnesses : undefined,
          forceAll: parsed.values.all || undefined
        };
      } else if (parsed.values.url) {
        spec = {
          name,
          transport: "http",
          url: parsed.values.url,
          envVars: envVars.length ? envVars : undefined,
          harnesses: harnesses.length ? harnesses : undefined,
          forceAll: parsed.values.all || undefined
        };
      } else if (parsed.values.cmd) {
        spec = {
          name,
          transport: "command",
          command: parsed.values.cmd,
          args: args.length ? args : undefined,
          envVars: envVars.length ? envVars : undefined,
          harnesses: harnesses.length ? harnesses : undefined,
          forceAll: parsed.values.all || undefined
        };
      } else {
        throw new Error("Specify one of --npm, --pypi, --url, or --cmd.");
      }

      const out = await runAddMcp(paths, spec, {
        dryRun: parsed.values["dry-run"],
        noSync: parsed.values["no-sync"],
        offline: parsed.values.offline
      });
      console.log(out);
      return;
    }

    if (sub === "remove" || sub === "rm") {
      const parsed = parseArgs({
        args: subRest,
        allowPositionals: true,
        options: {
          "dry-run": { type: "boolean", default: false },
          "no-sync": { type: "boolean", default: false },
          offline: { type: "boolean", default: false }
        }
      });
      const name = parsed.positionals[0];
      if (!name) {
        throw new Error("Usage: npx vibepack mcp remove <name>");
      }
      const out = await runRemoveMcp(paths, name, {
        dryRun: parsed.values["dry-run"],
        noSync: parsed.values["no-sync"],
        offline: parsed.values.offline
      });
      console.log(out);
      return;
    }

    throw new Error("Usage: npx vibepack mcp <add|remove> ...");
  }

  if (cmd === "sync") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const report = await runSync(paths, {
      dryRun: parsed.values["dry-run"],
      offline: parsed.values.offline
    });
    console.log(formatSyncReport(report));
    return;
  }

  if (cmd === "update") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean", default: false }
      }
    });
    const report = await runSync(paths, {
      dryRun: parsed.values["dry-run"],
      refresh: true
    });
    console.log(formatSyncReport(report));
    return;
  }

  if (cmd === "doctor") {
    const report = await runDoctor(paths);
    console.log(formatDoctorReport(report));
    if (report.failed > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "list" || cmd === "ls") {
    console.log(runList(paths));
    return;
  }

  if (cmd === "push") {
    console.log(runPush(paths, rest[0]));
    return;
  }

  if (cmd === "pull") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false }
      }
    });
    const out = await runPull(paths, parsed.positionals[0], {
      dryRun: parsed.values["dry-run"],
      noSync: parsed.values["no-sync"]
    });
    console.log(out);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run \`npx vibepack --help\` for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${(err as Error).message}`);
  process.exitCode = 1;
});
