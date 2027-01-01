# vibepack

Portable vibe packs, version-pinned MCP servers, and auto-mode guardrails across **Antigravity (`agy`)**, **Claude Code (`claude`)**, and **Codex (`codex`)**—with zero dotfiles maintenance.

## Why vibepack

- **Lockstep, version-pinned MCPs across every harness**: Declare an MCP once (`--npm`, `--pypi`, `--url`, or `--cmd`), pin exact versions in `vibepack.lock.json`, write native entries into Antigravity, Claude Code, and Codex, and bump them together with `vibepack update`.
- **Built-in battle-tested packs**: Ships out of the box with `builtin:working-agreements`, `builtin:web-and-bugs` (pinned `fetch` MCP + full evidence-first bug-fixing protocol), `builtin:cross-review` (multi-model peer review with live model checks), and `builtin:product-design` (flow and hierarchy, plus a visual-design skill so new sites do not all look machine-made). Add `builtin:headless-browser` to give agents a browser with no window for checking pages on a remote machine or inside a sandbox; it needs `playwright-cli`.
- **Auto mode + lightweight guardrails**: Defaults every installed harness to `auto` mode while enforcing explicit safety prompts (`ask`) for destructive git/find commands—without touching local secrets, unmanaged MCPs, or Claude’s local `autoMode` rules. Claude gets `permissions.defaultMode`, Codex gets `approvals_reviewer = "auto_review"` (only when unset). agy does not keep `auto` in its settings file, so start it with `agy --mode auto`; `doctor` reminds you.
- **Unattended work**: Set `"sandboxNetwork": true` under `guardrails` in your config or in one profile to let Codex's sandbox reach the network, so an overnight session can push, fetch and install packages without stopping. It is off by default, a pack cannot turn it on, and an existing Codex setting is left alone.
- **One-command multi-machine sync & profiles**: Push and pull `config.json` + `vibepack.lock.json` via a private GitHub repo, with optional named profiles (e.g. `mac` vs `spark`) that share common packs/rules while customizing machine-specific MCPs, rules, or packs.

## Quick start

```bash
# 0. Install the command (needs Go 1.27 or newer)
go install github.com/davejohnson/vibepack@latest

# 1. Initialize with built-in packs and preview changes
vibepack init --dry-run

# 2. Apply across detected harnesses
vibepack sync

# 3. Add a version-pinned MCP across every harness
vibepack mcp add context7 --npm @upstash/context7-mcp

# 4. Update packs & MCP versions together in lockstep
vibepack update

# 5. Verify prerequisites, auto mode, guardrails, MCP pins, and cross-review models
vibepack doctor
```

## Publish a pack

Start with a working example of every part:

```bash
vibepack new my-pack
```

That creates `rules.md` (instructions agents read every session), a `skills` folder (instructions for one kind of task, loaded when it matches), a `guidance` folder (longer notes a rule can point to) and `vibepack.json` (name, version, description, and any MCP servers, command permissions or required tools). The generated readme explains each one. Delete what you do not need.

To start from a pack you already like, add `--from builtin:<name>` or `--from gh:owner/repo` for an editable copy of it.

Once it is pushed to GitHub, run this from inside it:

```bash
vibepack publish
```

It shows what followers will get, flags anything that would stop them, and prints the line they use to follow you (`vibepack add gh:owner/repo`). For a public repository it also prints a link that asks for the pack to be listed on vibepack.sh. The command changes nothing and sends nothing.

### Several packs in one repository

A pack can sit in a folder of a repository, so one repository can hold a set of them. Followers name the folder:

```bash
vibepack add gh:owner/repo/security
```

A pack can also bring other packs with it. List them under `includes` in its `vibepack.json`:

```json
{
  "name": "everything",
  "version": "1.0.0",
  "includes": ["../core", "../security", "builtin:product-design"]
}
```

An entry is a built-in pack, or a path starting `./` or `../` to another pack in the same repository. A pack cannot include a pack from a different repository, so following one pack never installs a second source: followers add that themselves. Included packs are installed with the pack that includes them, each one once, and come from the same commit. `vibepack sync` shows which pack brought each in.

A pack followed from GitHub cannot read anything outside its repository: not through its folder, its includes, or links in its files. Folder names in a reference use only letters, numbers, dots, hyphens and underscores.

If you follow a pack directly and another pack also includes it, your direct copy and its pinned version are the one installed. A pack that a profile excludes is not brought back by an include.

## Multi-machine sync & named profiles

On your primary machine:

```bash
vibepack push <owner>/<private-sync-repo>
```

On a second machine:

```bash
vibepack pull <owner>/<private-sync-repo>
```

If your machines share most rules/packs but differ in a few MCPs, packs, or personal rules (for example, a dev laptop using a local build vs. a secondary machine using published npm packages), define named profiles in the same sync repo:

```bash
# Create and activate a profile on your dev machine
vibepack profile create mac --description "Dev laptop" --use
vibepack mcp add mytool --cmd node --arg /path/to/local/mcp.js --profile mac

# Define a second profile from the same machine without touching local harnesses
vibepack profile create spark --description "User-like machine"
vibepack mcp add mytool --npm @scope/mytool --profile spark

# Preview the second profile locally, then push both profiles together
vibepack sync --profile spark --dry-run
vibepack push <owner>/<private-sync-repo>

# On the second machine, pull and pin it to the "spark" profile
vibepack pull <owner>/<private-sync-repo> --profile spark
```

Only `config.json` (shared base + all profiles) and `vibepack.lock.json` are synced. Each machine remembers its own active profile in local `state.json`, and local auth tokens, Claude `autoMode` environment settings, unmanaged MCP servers, and machine-local interactive approvals are always preserved.
