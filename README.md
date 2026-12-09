# vibepack

Portable vibe packs, version-pinned MCP servers, and auto-mode guardrails across **Antigravity (`agy`)**, **Claude Code (`claude`)**, and **Codex (`codex`)**—with zero dotfiles maintenance.

## Why vibepack

- **Lockstep, version-pinned MCPs across every harness**: Declare an MCP once (`--npm`, `--pypi`, `--url`, or `--cmd`), pin exact versions in `vibepack.lock.json`, write native entries into Antigravity, Claude Code, and Codex, and bump them together with `npx vibepack update`.
- **Composable, updatable vibe packs**: Bundle concise working rules, standard Agent Skills (`SKILL.md`), guidance, pinned MCPs, CLI checks, and lightweight guardrails into versioned packs (`builtin:*`, `local:*`, `gh:owner/repo`).
- **Auto mode + lightweight guardrails**: Defaults every installed harness to `auto` mode while enforcing explicit safety prompts (`ask`) for destructive git/find commands—without maintaining giant legacy allowlists or touching local secrets.
- **One-command multi-machine sync**: Push and pull `config.json` + `vibepack.lock.json` via a private GitHub repo so macOS and Linux machines stay identical.

## Quick start

```bash
# 1. Initialize with built-in starter packs and preview changes
npx vibepack init --dry-run

# 2. Apply across detected harnesses
npx vibepack sync

# 3. Add a personal pack (supports vibepack.json or agent-setup layout automatically)
npx vibepack add local:~/projects/agent-setup

# 4. Add a version-pinned MCP across every harness
npx vibepack mcp add context7 --npm @upstash/context7-mcp

# 5. Update packs & MCP versions together in lockstep
npx vibepack update

# 6. Verify everything across installed harnesses
npx vibepack doctor
```

## Multi-machine sync (Mac + Linux)

On your primary machine:

```bash
npx vibepack push davejohnson/my-vibepack
```

On a second machine:

```bash
npx vibepack pull davejohnson/my-vibepack
```

Only `config.json` and `vibepack.lock.json` are synced. Local auth tokens, Claude `autoMode` environment settings, unmanaged MCP servers, and machine-local interactive approvals are always preserved.
