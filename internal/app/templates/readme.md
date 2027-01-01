# {{name}}

A vibepack: agent setup that anyone can follow with one command.
{{basedOn}}
## What is in here

| File | What it is | When agents read it |
|---|---|---|
| `rules.md` | Standing instructions | Every session |
| `skills/<name>/SKILL.md` | Instructions for one kind of task | Only when the task matches the skill's description |
| `guidance/*.md` | Longer reference notes | When a rule points to them |
| `vibepack.json` | The pack's name, version and description, and anything that is not a text file | Never; vibepack reads it |

Delete whatever you do not need. A pack with a single skill is still a pack,
and it does not even need `vibepack.json`.

## vibepack.json

The starter file has the three things every pack should say about itself
(`name`, `version`, `description`) and a `rules` entry pointing at `rules.md`.
Add any of these when you need them:

```json
{
  "mcps": [
    { "name": "context7", "transport": "npm", "package": "@upstash/context7-mcp", "version": "latest" }
  ],
  "guardrails": {
    "ask": [{ "cmd": ["git", "push"], "withAnyFlag": ["--force"] }],
    "allow": [{ "cmd": ["npm", "test"] }]
  },
  "prerequisites": [
    { "cmd": "rg", "required": true, "purpose": "Fast code search" }
  ]
}
```

- `mcps`: MCP servers to install for followers. `transport` is `npm`, `pypi`,
  `http` (with `url`) or `command` (with `command`). Versions are pinned for
  each follower when they sync.
- `guardrails`: commands the agent must ask before running (`ask`), may run
  without asking (`allow`) or must never run (`deny`).
- `prerequisites`: command-line tools the pack expects, checked by `vibepack doctor`.

Followers see all of this listed before they add your pack, so keep
permissions to what the pack really needs.

## More than one pack

One repository can hold several packs, each in its own folder with its own
files. Followers name the folder: `vibepack add gh:owner/repo/folder`.

A pack can bring others with it. List them under `includes`:

```json
{ "includes": ["../core", "builtin:product-design"] }
```

An entry is a built-in pack or a path starting `./` or `../` to another
pack in the same repository. A pack cannot include one from a different
repository.

## Try it, then share it

```bash
vibepack add .       # try it on your own machine
vibepack publish     # check it and get the line people use to follow it
```
