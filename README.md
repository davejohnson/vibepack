# vibepack

Portable vibe packs, version-pinned MCP servers, and auto-mode guardrails across **Antigravity (`agy`)**, **Claude Code (`claude`)**, and **Codex (`codex`)**—with zero dotfiles maintenance.

## Why vibepack

- **Lockstep, version-pinned MCPs across every harness**: Declare an MCP once (`--npm`, `--pypi`, `--url`, or `--cmd`), pin exact versions in `vibepack.lock.json`, write native entries into Antigravity, Claude Code, and Codex, and bump them together with `npx vibepack update`.
- **Built-in battle-tested packs**: Ships out of the box with `builtin:working-agreements`, `builtin:web-and-bugs` (pinned `fetch` MCP + full evidence-first bug-fixing protocol), `builtin:cross-review` (multi-model peer review with live model checks), and `builtin:product-design`.
- **Auto mode + lightweight guardrails**: Defaults every installed harness to `auto` mode while enforcing explicit safety prompts (`ask`) for destructive git/find commands—without touching local secrets, unmanaged MCPs, or Claude’s local `autoMode` rules.
- **One-command multi-machine sync**: Push and pull `config.json` + `vibepack.lock.json` via a private GitHub repo so macOS and Linux machines stay identical.

## Quick start

```bash
# 1. Initialize with built-in packs and preview changes
npx vibepack init --dry-run

# 2. Apply across detected harnesses
npx vibepack sync

# 3. Add a version-pinned MCP across every harness
npx vibepack mcp add context7 --npm @upstash/context7-mcp

# 4. Update packs & MCP versions together in lockstep
npx vibepack update

# 5. Verify prerequisites, auto mode, guardrails, MCP pins, and cross-review models
npx vibepack doctor
```

## Multi-machine sync (Mac + Linux)

On your primary machine:

```bash
npx vibepack push <owner>/<private-sync-repo>
```

On a second machine:

```bash
npx vibepack pull <owner>/<private-sync-repo>
```

Only `config.json` and `vibepack.lock.json` are synced. Local auth tokens, Claude `autoMode` environment settings, unmanaged MCP servers, and machine-local interactive approvals are always preserved.
