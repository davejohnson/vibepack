#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolvePaths } from "./paths.js";
import type { HarnessId, McpSpec } from "./types.js";
import { runInit } from "./commands/init.js";
import { formatSyncReport, runSync } from "./commands/sync.js";
import { formatDoctorReport, runDoctor } from "./commands/doctor.js";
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
} from "./commands/manage.js";
import { runPull, runPush } from "./commands/remote.js";
import { formatPublishReport, runPublish } from "./commands/publish.js";
import { formatNewReport, runNew } from "./commands/new.js";
import { loadPack } from "./packs/loader.js";

const HELP = `vibepack — portable vibe packs, version-pinned MCPs, and auto-mode guardrails
for Antigravity (agy), Claude Code, and Codex.

Usage:
  npx vibepack <command> [options]

Commands:
  init                      Create ~/.config/vibepack/config.json and sync
    --pack <ref>            Pack to include (repeatable; defaults to 4 starter packs)
    --remote <owner/repo>   Private GitHub repo for multi-machine push/pull
    --profile <name>        Create and activate an initial machine profile
    --dry-run               Preview changes without writing harness configs
    --no-sync               Only write config.json without syncing
    --force                 Overwrite existing config.json

  add <pack>                Add a pack (builtin:<name>, local:<path>, or gh:owner/repo[/folder])
    --profile <name>        Scope pack to a specific named profile
  remove <pack>             Remove a pack (or exclude a shared pack within --profile)
    --profile <name>        Scope removal/exclusion to a specific named profile

  mcp add <name>            Add a version-pinned MCP server synced across all harnesses
    --npm <package>         npm package (pinned via npx -y <pkg>@<version>)
    --pypi <package>        PyPI package (pinned via uvx <pkg>==<version>)
    --url <url>             Remote HTTP MCP endpoint
    --cmd <command>         Local executable command
    --version <ver>         Exact version or "latest" (default: latest, locked in lockfile)
    --arg <value>           Extra argument (repeatable)
    --env-var <NAME>        Required environment variable name (repeatable; never stores secret)
    --harness <id>          Restrict to harness: agy, claude, codex (repeatable)
    --profile <name>        Scope MCP to a specific named profile (e.g. mac, spark)
    --all                   Force install even if a harness has a native equivalent
  mcp remove <name>         Remove a user MCP server (or exclude it within --profile)
    --profile <name>        Scope removal/exclusion to a specific named profile

  profile list              List configured profiles and show the active machine profile
  profile create <name>     Create a named profile override in config.json
    --description <text>    Optional description
    --use                   Immediately activate and sync this profile
  profile use <name>        Switch this machine's active profile ("default" or --none for base)
    --none                  Clear active profile and use the shared base config
  profile remove <name>     Delete a named profile from config.json

  sync                      Compile active packs & pinned MCPs into all installed harnesses
    --profile <name>        Sync a specific profile (with --dry-run, previews without switching)
    --dry-run               Preview changes without modifying harness configs
    --offline               Skip registry lookups and use lockfile versions

  update                    Check GitHub packs and npm/PyPI MCPs for updates, pin, and sync
    --profile <name>        Update using a specific profile
    --dry-run               Preview available updates without writing

  doctor                    Verify prerequisites, auto mode, guardrails, skills, and MCP pins
    --profile <name>        Verify against a specific profile
  list                      Show detected harnesses, active profile, packs, and pinned MCPs
    --profile <name>        Inspect a specific profile

  new <name>                Create a starter pack in a new folder, with every file explained
    --from <pack>           Start from an editable copy of an existing pack (builtin:<name>, gh:owner/repo)
  publish [path]            Check a pack you wrote can be followed, and show how to share it
                            (read-only; run it in the pack's repository)

  push [owner/repo]         Push config.json (all profiles) + lockfile to your private sync repo
  pull [owner/repo]         Pull config.json + lockfile and sync this machine
    --profile <name>        Select and persist this machine's active profile ("default" for base)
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
        profile: { type: "string" },
        force: { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const out = await runInit(paths, {
      packs: parsed.values.pack,
      remoteRepo: parsed.values.remote,
      profile: parsed.values.profile,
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
        profile: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const target = parsed.positionals[0];
    if (!target) {
      throw new Error("Usage: npx vibepack add <pack> [--profile <name>]");
    }
    const out = await runAddPack(paths, target, {
      profile: parsed.values.profile,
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
        profile: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const target = parsed.positionals[0];
    if (!target) {
      throw new Error("Usage: npx vibepack remove <pack> [--profile <name>]");
    }
    const out = await runRemovePack(paths, target, {
      profile: parsed.values.profile,
      dryRun: parsed.values["dry-run"],
      noSync: parsed.values["no-sync"],
      offline: parsed.values.offline
    });
    console.log(out);
    return;
  }

  if (cmd === "profile" || cmd === "profiles") {
    const sub = rest[0] ?? "list";
    const subRest = rest.slice(1);

    if (sub === "list" || sub === "ls") {
      console.log(runProfileList(paths));
      return;
    }

    if (sub === "create" || sub === "add") {
      const parsed = parseArgs({
        args: subRest,
        allowPositionals: true,
        options: {
          description: { type: "string" },
          use: { type: "boolean", default: false },
          "dry-run": { type: "boolean", default: false },
          "no-sync": { type: "boolean", default: false },
          offline: { type: "boolean", default: false }
        }
      });
      const name = parsed.positionals[0];
      if (!name) {
        throw new Error("Usage: npx vibepack profile create <name> [--description <text>] [--use]");
      }
      const out = await runProfileCreate(paths, name, {
        description: parsed.values.description,
        use: parsed.values.use,
        dryRun: parsed.values["dry-run"],
        noSync: parsed.values["no-sync"],
        offline: parsed.values.offline
      });
      console.log(out);
      return;
    }

    if (sub === "use" || sub === "switch") {
      const parsed = parseArgs({
        args: subRest,
        allowPositionals: true,
        options: {
          none: { type: "boolean", default: false },
          "dry-run": { type: "boolean", default: false },
          "no-sync": { type: "boolean", default: false },
          offline: { type: "boolean", default: false }
        }
      });
      const name = parsed.values.none ? null : parsed.positionals[0];
      if (name === undefined) {
        throw new Error("Usage: npx vibepack profile use <name|default> | --none");
      }
      const out = await runProfileUse(paths, name, {
        dryRun: parsed.values["dry-run"],
        noSync: parsed.values["no-sync"],
        offline: parsed.values.offline
      });
      console.log(out);
      return;
    }

    if (sub === "remove" || sub === "rm" || sub === "delete") {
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
        throw new Error("Usage: npx vibepack profile remove <name>");
      }
      const out = await runProfileRemove(paths, name, {
        dryRun: parsed.values["dry-run"],
        noSync: parsed.values["no-sync"],
        offline: parsed.values.offline
      });
      console.log(out);
      return;
    }

    throw new Error("Usage: npx vibepack profile <list|create|use|remove> ...");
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
          profile: { type: "string" },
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
        profile: parsed.values.profile,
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
          profile: { type: "string" },
          "dry-run": { type: "boolean", default: false },
          "no-sync": { type: "boolean", default: false },
          offline: { type: "boolean", default: false }
        }
      });
      const name = parsed.positionals[0];
      if (!name) {
        throw new Error("Usage: npx vibepack mcp remove <name> [--profile <name>]");
      }
      const out = await runRemoveMcp(paths, name, {
        profile: parsed.values.profile,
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
        profile: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        offline: { type: "boolean", default: false }
      }
    });
    const report = await runSync(paths, {
      profile: parsed.values.profile,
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
        profile: { type: "string" },
        "dry-run": { type: "boolean", default: false }
      }
    });
    const report = await runSync(paths, {
      profile: parsed.values.profile,
      dryRun: parsed.values["dry-run"],
      refresh: true
    });
    console.log(formatSyncReport(report));
    return;
  }

  if (cmd === "new") {
    const parsed = parseArgs({ args: rest, allowPositionals: true, options: { from: { type: "string" } } });
    const name = parsed.positionals[0];
    if (!name) throw new Error("Give the pack a name, for example: npx vibepack new my-pack");
    const from = parsed.values.from
      ? loadPack(parsed.values.from, { homeDir: paths.homeDir, packsCacheDir: paths.packsCacheDir, refresh: true })
      : undefined;
    console.log(formatNewReport(runNew(name, { from })));
    return;
  }

  if (cmd === "publish") {
    const parsed = parseArgs({ args: rest, allowPositionals: true, options: {} });
    const report = runPublish(parsed.positionals[0] ?? process.cwd());
    console.log(formatPublishReport(report));
    if (report.problems.length > 0) process.exitCode = 1;
    return;
  }

  if (cmd === "doctor") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        profile: { type: "string" }
      }
    });
    const report = await runDoctor(paths, {
      profile: parsed.values.profile
    });
    console.log(formatDoctorReport(report));
    if (report.failed > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "list" || cmd === "ls") {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        profile: { type: "string" }
      }
    });
    console.log(runList(paths, { profile: parsed.values.profile }));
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
        profile: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "no-sync": { type: "boolean", default: false }
      }
    });
    const out = await runPull(paths, parsed.positionals[0], {
      profile: parsed.values.profile,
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
