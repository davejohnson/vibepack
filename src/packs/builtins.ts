import type { LoadedPack, PackManifest } from "../types.js";

const BUILTIN_MANIFESTS: Record<string, PackManifest> = {
  "safe-git-github": {
    schemaVersion: 1,
    name: "safe-git-github",
    version: "0.1.0",
    description: "Auto-mode defaults, destructive git guardrails, read-only GitHub CLI rules, and clean worktree/PR hygiene.",
    tags: ["git", "github", "guardrails"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    },
    rules: [
      {
        id: "safe-git-github",
        content: [
          "## Git & GitHub hygiene",
          "",
          "- Keep the main git checkout on the default branch; use a separate `git worktree` for feature or task branches.",
          "- Run `gh` commands standalone without shell piping; use `--json`, `--jq`, `--template`, and `--limit` instead.",
          "- Before pushing, list commits ahead of the default branch and confirm all belong to the current task. Never force-push or delete unmerged work without explicit approval."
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
        installHint: {
          macos: "brew install gh",
          linux: "sudo apt-get install gh"
        }
      }
    ]
  },

  "code-search-verify": {
    schemaVersion: 1,
    name: "code-search-verify",
    version: "0.1.0",
    description: "Fast low-token code search (rg, ast-grep) and destructive find guardrails.",
    tags: ["search", "verification"],
    compatibility: {
      harnesses: ["agy", "claude", "codex"]
    },
    rules: [
      {
        id: "code-search-verify",
        content: [
          "## Code search & verification",
          "",
          "- Default to `rg` for code lookups: find symbol names and line numbers first, then read only the matching block.",
          "- Use `ast-grep` when available for structural queries.",
          "- Keep routine tool output concise and inspect test or build failures directly before claiming success."
        ].join("\n")
      }
    ],
    guardrails: {
      ask: [
        { cmd: ["find"], withAnyFlag: ["-delete", "-exec", "-execdir", "-ok", "-okdir"] }
      ]
    },
    prerequisites: [
      {
        cmd: "rg",
        required: true,
        purpose: "Fast, low-token text search",
        installHint: {
          macos: "brew install ripgrep",
          linux: "sudo apt-get install ripgrep"
        }
      },
      {
        cmd: "ast-grep",
        required: false,
        purpose: "Structural AST code search",
        installHint: {
          macos: "brew install ast-grep",
          linux: "uv tool install ast-grep-cli"
        }
      }
    ]
  },

  "web-and-bugs": {
    schemaVersion: 1,
    name: "web-and-bugs",
    version: "0.1.0",
    description: "Version-pinned fetch MCP (native-aware) plus evidence-first bug-fixing guidance.",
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
          "- Use built-in web search/fetch tools or the `fetch` MCP server for public documentation lookups instead of shell `curl`/`wget`.",
          "- For bugs, read `~/.agents/guidance/bug-fixes.md` before runtime edits: challenge the diagnosis with independent evidence, reproduce a failing boundary regression first, and verify affected paths."
        ].join("\n")
      }
    ],
    guidance: [
      {
        relativePath: "bug-fixes.md",
        content: [
          "# Bug Fixing Protocol",
          "",
          "1. **Gather independent evidence before editing runtime code.** Reproduce the issue and confirm the mechanism rather than guessing from a single symptom.",
          "2. **Challenge your hypothesis.** Look for a counterexample or alternative root cause before committing to a fix.",
          "3. **Write a failing boundary regression test first.** Observe it fail for the right reason, apply the minimal fix, and verify the regression passes.",
          "4. **Check adjacent paths and report gaps.** Call out anything you could not verify directly."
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
  }
};

export const DEFAULT_BUILTIN_PACKS = [
  "builtin:safe-git-github",
  "builtin:code-search-verify",
  "builtin:web-and-bugs"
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

  const rules = (manifest.rules ?? []).map((r, idx) => ({
    id: r.id ?? `${manifest.name}-${idx}`,
    content: r.content ?? "",
    harnesses: r.harnesses
  }));

  const guidance = (manifest.guidance ?? []).map((g) => ({
    relativePath: g.relativePath,
    content: g.content,
    sourcePack: `builtin:${manifest.name}`
  }));

  return {
    id: `builtin:${manifest.name}`,
    source: `builtin:${manifest.name}`,
    manifest,
    rules,
    skills: [],
    guidance,
    mcps: manifest.mcps ?? [],
    guardrails: manifest.guardrails,
    prerequisites: manifest.prerequisites ?? []
  };
}
