import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GuidanceEntry, LoadedPack, PackManifest, SkillEntry } from "../types.js";

function findPackageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "packs")) && fs.existsSync(path.join(dir, "package.json"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function getBundledPacksDir(): string {
  return path.join(findPackageRoot(), "packs");
}

function collectBundledSkills(packName: string, sourcePack: string): SkillEntry[] {
  const skillsRoot = path.join(getBundledPacksDir(), packName, "skills");
  if (!fs.existsSync(skillsRoot)) return [];
  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
  const out: SkillEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(skillsRoot, entry.name);
    if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
      out.push({ name: entry.name, sourceDir: skillDir, sourcePack });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function collectBundledGuidance(packName: string, sourcePack: string): GuidanceEntry[] {
  const guidanceRoot = path.join(getBundledPacksDir(), packName, "guidance");
  if (!fs.existsSync(guidanceRoot)) return [];
  const entries = fs.readdirSync(guidanceRoot, { withFileTypes: true });
  const out: GuidanceEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    out.push({
      relativePath: entry.name,
      sourcePath: path.join(guidanceRoot, entry.name),
      sourcePack
    });
  }
  return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

const WORKING_AGREEMENTS_RULES = `# Working agreements

Lead with the result, action or blocker and why it matters. Use everyday words.
Write in plain English, not walls of file paths, inline code spans, or file links.
Mention a file path only when I need to open, edit, or run that exact file;
otherwise describe the concept or change in normal words.
Separate observations from assumptions. Report failures, uncertainty and unverified
outcomes. Correct overstatements. Keep technical proof in the PR or log unless it
helps a decision. After approved work, keep the result and link brief.

Continue authorized work. When an error or tool result names the next step and
it is within what I asked for, take it and tell me in a sentence instead of
asking. Do not just report facts and stop: say what you think we should do,
based on what you have seen, and why. When a decision is mine, give your
recommendation first, then ask a natural question that names the action, data,
destination, cost or disruption and what happens next. Reuse approval within
scope. Make the final response self-contained.

Drive the work forward. Every reply, even a short one to my "cool" or
"thanks", ends with the next step you recommend: name the specific item (the
next pull request, the failing check, the release) and why it comes next.
Start it when it is within what I asked for. Otherwise ask one direct question
that would start it, such as "Shall I merge #12 next? It is the smallest and
its checks pass." Never end on a recap of what is still open or untouched;
that leaves me to work out the next move. Say no further action is needed only
when nothing is left.
Never ask whether to close the chat or mention closing it. An error, a merge
or a finished task does not end the chat; I decide that.

Before any tool call that will make me approve it or that changes something
outside this folder (a deploy, a launch, an apply, a merge, a delete), first
tell me in two or three plain sentences what you are about to do, what it will
change or cost, and why it is the right step now. The approval prompt shows me
only a tool name, so I must be able to say yes or no from your message alone.

## Context and agents

Keep routine searches, edits, tests and GitHub checks in the main chat. Start or
reassign agents only when I explicitly ask for parallel work or a required
independent review calls for one. Search likely paths, read relevant sections
once and batch independent checks.

For code lookups, default to \`rg\`. Find symbol names and line numbers first,
then read the matching function or block. Use \`ast-grep\` when available for
structural questions, such as finding calls with a particular argument pattern.

Discover tool names before fetching definitions.
Extract relevant fields. Aim for 2,000 tokens or less of routine output. Keep
verbose logs in files and inspect failures before claiming success.
Give agents a bounded deliverable, relevant evidence, constraints and a stopping
condition. Prefer fresh context. Collect existing agents’ findings once and
finish in the main chat. Revisit a required review only for changed evidence,
unresolved findings or an explicit request.
Avoid status-only exchanges and repeated checks. Preserve required CI and reviews.
When waiting for CI or a long command, use one watcher with a long wait.
Report completion, failure, or a decision I need to make.

## GitHub lookups

- Run \`gh\` commands standalone without piping (\`| jq\`, \`| head\`, \`| tail\`, \`| grep\`,
  \`| python3\`) or shell chaining. Use \`gh\`'s built-in \`--json\`, \`--jq\`, \`--template\`,
  and \`--limit\` flags instead. If large output needs filtering, write it to a scratch
  file and inspect it locally.

## Shared agent setup

- Global agent rules, guidance, skills, MCP servers, and guardrails are managed
  by \`vibepack\` (\`~/.config/vibepack/config.json\`).
- Whenever you change global setup, update the pack or \`vibepack\` config rather
  than only local harness files, run \`vibepack sync\` and \`vibepack doctor\`, and
  push updates when a remote sync repo is configured. Never commit secrets or
  machine-local settings.

## Engineering

- For retries, cancellation or concurrent updates, name states, transitions and
  invariants. Use a state machine when order matters. Reuse workflow machinery.
  Verify lost claims. Enforce ownership in the renewal or result write. Replay
  late and duplicate events in meaningful orders, using a small model for complex
  cases. Verify stored results and exactly-once completion effects.

## Delivery

Never check out a task or feature branch in the main git checkout folder. Keep
the main checkout on the default branch and create a separate \`git worktree\` for
any branch work.

Target the default branch. Wait for a dependency to merge or include its commits
in the same PR. Before each push, list added commits against the default branch
and confirm all belong to the task. Stop and ask before pushing another session's
commit. Title and link PRs by the feature and benefit, and format every mentioned
PR or issue number as a clickable Markdown link. Explain each user-visible
problem, cause and change. Include affected environments, rollout and measured
performance where relevant. Link detailed evidence.

Before calling a task done, commit and push task changes, link an open or merged PR and
verify every task worktree is clean, including untracked files. Preserve unrelated
work. Report blockers and who acts next. Immediately after a merge (whether you
merged it or the user reported it) or when abandoning a task, remove the task's
worktrees and local and remote branches, and leave the main checkout on the
default branch fast-forward pulled from origin when clean. Never remove the
folder this chat is running in: if the merged work lived there, keep the
folder, fetch, and start its next branch from the latest default branch so the
chat can carry on. Protect dirty or active
worktrees and other sessions' branches and stashes. Ask before deleting unmerged
work outside an open PR. Explain what would be lost and list anything left behind.

Accept a reported merge. A reported merge suffices for task-branch cleanup. After
an authorized merge, finish the worktree/branch cleanup and main fast-forward pull
above, then report the merged PR link and recommend the next piece of queued
work, as above. Check an ambiguous outcome once
and report queued auto-merge as queued. Preserve required pre-merge checks,
requested release validation and independently scheduled reviews.`;

const BUILTIN_MANIFESTS: Record<string, PackManifest> = {
  "working-agreements": {
    schemaVersion: 1,
    name: "working-agreements",
    version: "0.1.0",
    description:
      "Battle-tested working agreements, auto-mode defaults, destructive git/find guardrails, and rg/ast-grep/gh prerequisites.",
    tags: ["core", "git", "github", "guardrails", "engineering"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    },
    rules: [
      {
        id: "working-agreements",
        content: WORKING_AGREEMENTS_RULES
      }
    ],
    guardrails: {
      mode: "auto",
      allow: [
        { cmd: ["gh", "pr", ["view", "list", "checks", "diff", "status"]] },
        { cmd: ["gh", "issue", ["view", "list", "status"]] },
        { cmd: ["gh", "run", ["view", "list"]] },
        { cmd: ["gh", "repo", ["view", "list"]] },
        { cmd: ["gh", "workflow", ["view", "list"]] },
        { cmd: ["gh", "release", ["view", "list"]] },
        { cmd: ["gh", "search", ["repos", "issues", "prs", "code"]] },
        { cmd: ["gh", "auth", "status"] },
        { cmd: ["git", ["status", "diff", "log", "show", "branch", "rev-parse", "remote", "tag", "ls-files"]] },
        { cmd: ["git", ["add", "commit", "switch", "checkout", "merge", "worktree", "stash", "fetch", "pull", "push", "clone"]] }
      ],
      ask: [
        { cmd: ["git", "push"], withAnyFlag: ["--force", "-f", "--force-with-lease", "--mirror", "--delete"] },
        { cmd: ["git", "branch", "-D"] },
        { cmd: ["git", "stash", ["drop", "clear"]] },
        { cmd: ["git", "reset", "--hard"] },
        { cmd: ["git", "clean"] },
        { cmd: ["find"], withAnyFlag: ["-delete", "-exec", "-execdir", "-ok", "-okdir"] }
      ]
    },
    prerequisites: [
      {
        cmd: "rg",
        required: true,
        purpose: "Fast, low-token text search",
        installHint: { macos: "brew install ripgrep", linux: "sudo apt-get install ripgrep" }
      },
      {
        cmd: "ast-grep",
        required: false,
        purpose: "Structural AST code lookups",
        installHint: { macos: "brew install ast-grep", linux: "uv tool install ast-grep-cli" }
      },
      {
        cmd: "gh",
        required: true,
        purpose: "Standalone GitHub PR/issue/check lookups",
        installHint: { macos: "brew install gh", linux: "sudo apt-get install gh" }
      }
    ]
  },

  "web-and-bugs": {
    schemaVersion: 1,
    name: "web-and-bugs",
    version: "0.1.0",
    description: "Version-pinned fetch MCP (native-aware) plus the full evidence-first bug-fixing protocol.",
    tags: ["web", "mcp", "debugging"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    },
    rules: [
      {
        id: "web-and-bugs",
        content: [
          "## Web lookups & bug fixing",
          "",
          "- To read public documentation and web pages, use your built-in web search/fetch tools or the `fetch` MCP tool, not shell commands (`curl`, `wget`, `python3`, `node`, etc.). Checking how a site responds is different: when the task needs a status code, redirect, header, certificate or DNS answer, run the read-only request from the shell without asking.",
          "- For bugs, read `~/.agents/guidance/bug-fixes.md` before runtime edits. Challenge the diagnosis with independent evidence and a counterexample. Observe a failing boundary regression first, check affected paths, retain coverage in required CI and report evidence and gaps."
        ].join("\n")
      }
    ],
    mcps: [
      {
        name: "fetch",
        transport: "pypi",
        package: "mcp-server-fetch",
        version: "latest",
        skipIfNative: ["web-fetch"],
        description: "Fetch web pages and docs cleanly as markdown"
      }
    ],
    guardrails: {
      allowMcp: ["fetch/*"],
      allowNativeWeb: true
    },
    prerequisites: [
      {
        cmd: "uvx",
        required: true,
        checkNonLoginPath: true,
        purpose: "Runs version-pinned Python MCP servers like mcp-server-fetch",
        installHint: {
          macos: "brew install uv",
          linux: "curl -LsSf https://astral.sh/uv/install.sh | sh"
        }
      }
    ]
  },

  "cross-review": {
    schemaVersion: 1,
    name: "cross-review",
    version: "0.1.0",
    description:
      "Multi-model peer review skill: let Claude Code, Codex, and Antigravity review each other's work with live model checks.",
    tags: ["review", "multi-model", "skills"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    }
  },

  "product-design": {
    schemaVersion: 1,
    name: "product-design",
    version: "0.2.0",
    description:
      "Design skills: product-design for user intent, information hierarchy, UI copy and review, plus visual-design for giving sites a deliberate look instead of the generic AI-made default.",
    tags: ["design", "ui", "skills"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    }
  },

  "headless-browser": {
    schemaVersion: 1,
    name: "headless-browser",
    version: "0.1.0",
    description:
      "Headless browser skill: load a page, read its errors, take screenshots and click through a flow on machines with no screen, including inside an agent sandbox.",
    tags: ["browser", "testing", "skills"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    },
    prerequisites: [
      {
        cmd: "playwright-cli",
        required: false,
        purpose: "Drives the headless browser for the headless-browser skill",
        installHint: {
          macos: "npm install -g @playwright/cli && playwright-cli install-browser chromium",
          linux: "npm install -g @playwright/cli && playwright-cli install-browser chromium"
        }
      }
    ]
  },

  // Granular packs remain available for users who want a minimal subset
  "safe-git-github": {
    schemaVersion: 1,
    name: "safe-git-github",
    version: "0.1.0",
    description: "Minimal pack: auto-mode defaults, destructive git guardrails, and standalone gh rules.",
    tags: ["git", "github", "guardrails"],
    compatibility: { harnesses: ["agy", "claude", "codex"] },
    rules: [
      {
        id: "safe-git-github",
        content: [
          "## Git & GitHub hygiene",
          "",
          "- Keep the main git checkout on the default branch; use a separate `git worktree` for feature or task branches.",
          "- Run `gh` commands standalone without shell piping; use `--json`, `--jq`, `--template`, and `--limit` instead.",
          "- Before pushing, list commits ahead of the default branch and confirm all belong to the current task."
        ].join("\n")
      }
    ],
    guardrails: {
      mode: "auto",
      allow: [
        { cmd: ["gh", "pr", ["view", "list", "checks", "diff", "status"]] },
        { cmd: ["gh", "issue", ["view", "list", "status"]] },
        { cmd: ["gh", "run", ["view", "list"]] },
        { cmd: ["gh", "repo", ["view", "list"]] },
        { cmd: ["gh", "workflow", ["view", "list"]] },
        { cmd: ["gh", "release", ["view", "list"]] },
        { cmd: ["gh", "search", ["repos", "issues", "prs", "code"]] },
        { cmd: ["gh", "auth", "status"] },
        { cmd: ["git", ["status", "diff", "log", "show", "branch", "rev-parse", "remote", "tag", "ls-files"]] },
        { cmd: ["git", ["add", "commit", "switch", "checkout", "merge", "worktree", "stash", "fetch", "pull", "push", "clone"]] }
      ],
      ask: [
        { cmd: ["git", "push"], withAnyFlag: ["--force", "-f", "--force-with-lease", "--mirror", "--delete"] },
        { cmd: ["git", "branch", "-D"] },
        { cmd: ["git", "stash", ["drop", "clear"]] },
        { cmd: ["git", "reset", "--hard"] },
        { cmd: ["git", "clean"] }
      ]
    },
    prerequisites: [
      {
        cmd: "gh",
        required: true,
        purpose: "Standalone GitHub PR/issue/check lookups",
        installHint: { macos: "brew install gh", linux: "sudo apt-get install gh" }
      }
    ]
  },

  "code-search-verify": {
    schemaVersion: 1,
    name: "code-search-verify",
    version: "0.1.0",
    description: "Minimal pack: fast low-token code search (rg, ast-grep) and destructive find guardrails.",
    tags: ["search", "verification"],
    compatibility: { harnesses: ["agy", "claude", "codex"] },
    rules: [
      {
        id: "code-search-verify",
        content: [
          "## Code search & verification",
          "",
          "- Default to `rg` for code lookups: find symbol names and line numbers first, then read only the matching block.",
          "- Use `ast-grep` when available for structural queries."
        ].join("\n")
      }
    ],
    guardrails: {
      ask: [{ cmd: ["find"], withAnyFlag: ["-delete", "-exec", "-execdir", "-ok", "-okdir"] }]
    },
    prerequisites: [
      {
        cmd: "rg",
        required: true,
        purpose: "Fast, low-token text search",
        installHint: { macos: "brew install ripgrep", linux: "sudo apt-get install ripgrep" }
      },
      {
        cmd: "ast-grep",
        required: false,
        purpose: "Structural AST code search",
        installHint: { macos: "brew install ast-grep", linux: "uv tool install ast-grep-cli" }
      }
    ]
  }
};

export const DEFAULT_BUILTIN_PACKS = [
  "builtin:working-agreements",
  "builtin:web-and-bugs",
  "builtin:cross-review",
  "builtin:product-design"
] as const;

export function listBuiltinPacks(): PackManifest[] {
  return Object.values(BUILTIN_MANIFESTS);
}

export function loadBuiltinPack(name: string): LoadedPack {
  const manifest = BUILTIN_MANIFESTS[name];
  if (!manifest) {
    const available = Object.keys(BUILTIN_MANIFESTS).join(", ");
    throw new Error(`Unknown built-in pack "${name}". Available built-ins: ${available}`);
  }

  const sourcePack = `builtin:${manifest.name}`;
  const rules = (manifest.rules ?? []).map((r, idx) => ({
    id: r.id ?? `${manifest.name}-${idx}`,
    content: r.content ?? "",
    harnesses: r.harnesses
  }));

  const skills = collectBundledSkills(manifest.name, sourcePack);
  const bundledGuidance = collectBundledGuidance(manifest.name, sourcePack);
  const inlineGuidance = (manifest.guidance ?? []).map((g) => ({
    relativePath: g.relativePath,
    content: g.content,
    sourcePack
  }));

  return {
    id: sourcePack,
    source: sourcePack,
    manifest,
    rules,
    skills,
    guidance: [...bundledGuidance, ...inlineGuidance],
    mcps: manifest.mcps ?? [],
    guardrails: manifest.guardrails,
    prerequisites: manifest.prerequisites ?? []
  };
}
