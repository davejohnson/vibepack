import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveInclude } from "../packs/loader.js";
import { runCommand } from "../utils/exec.js";
import type { LoadedPack, PackManifest } from "../types.js";

export const STARTER_SKILL = "example-skill";
export const STARTER_GUIDANCE = "example.md";
export const STARTER_RULE_MARKER = "Replace this with your own standing instructions.";

export interface NewPackResult {
  dir: string;
  /** Reference of the pack this one was copied from, when started with --from */
  basedOn?: string;
  files: string[];
  gitInitialized: boolean;
  /** Packs the original included from its own repository, which a copy cannot include. */
  leftOut?: string[];
}

function starterFiles(name: string): Record<string, string> {
  const manifest = {
    schemaVersion: 1,
    name,
    version: "0.1.0",
    description: "One line saying what this pack is for.",
    rules: [{ id: name, file: "rules.md" }]
  };

  return {
    "vibepack.json": `${JSON.stringify(manifest, null, 2)}\n`,

    "rules.md": `## ${name}

${STARTER_RULE_MARKER}

Rules are read by every agent at the start of every session, so keep them
short and always true. Good rules are habits: how to report results, what to
check before pushing, which tool to prefer.

- Example: run the tests before saying a change works.
`,

    [`skills/${STARTER_SKILL}/SKILL.md`]: `---
name: ${STARTER_SKILL}
description: Say when an agent should use this skill and when it should not. Agents read only this line to decide, so be specific about the kind of task.
---

# What to do

A skill is a set of instructions for one kind of task. Unlike rules, an agent
loads it only when the task matches the description above, so it can be as
long and detailed as the task needs.

Rename this folder and the name above to match (they must be the same), then
replace this text with your steps. Supporting files can sit beside this one.
`,

    [`guidance/${STARTER_GUIDANCE}`]: `# Example guidance

Guidance is longer reference material: a checklist, a protocol, a style guide.
Agents do not read it unless something tells them to, so point to it from
rules.md, for example: "For bugs, read ~/.agents/guidance/${STARTER_GUIDANCE} first."

Each file in this folder is installed to ~/.agents/guidance/ under the same name.
`,

    "README.md": readme(name)
  };
}

function readme(name: string, basedOn?: string): string {
  return `# ${name}

A vibepack: agent setup that anyone can follow with one command.
${basedOn ? `\nStarted as a copy of \`${basedOn}\`. Credit the original and check its licence before you publish.\n` : ""}
## What is in here

| File | What it is | When agents read it |
|---|---|---|
| \`rules.md\` | Standing instructions | Every session |
| \`skills/<name>/SKILL.md\` | Instructions for one kind of task | Only when the task matches the skill's description |
| \`guidance/*.md\` | Longer reference notes | When a rule points to them |
| \`vibepack.json\` | The pack's name, version and description, and anything that is not a text file | Never; vibepack reads it |

Delete whatever you do not need. A pack with a single skill is still a pack,
and it does not even need \`vibepack.json\`.

## vibepack.json

The starter file has the three things every pack should say about itself
(\`name\`, \`version\`, \`description\`) and a \`rules\` entry pointing at \`rules.md\`.
Add any of these when you need them:

\`\`\`json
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
\`\`\`

- \`mcps\`: MCP servers to install for followers. \`transport\` is \`npm\`, \`pypi\`,
  \`http\` (with \`url\`) or \`command\` (with \`command\`). Versions are pinned for
  each follower when they sync.
- \`guardrails\`: commands the agent must ask before running (\`ask\`), may run
  without asking (\`allow\`) or must never run (\`deny\`).
- \`prerequisites\`: command-line tools the pack expects, checked by \`vibepack doctor\`.

Followers see all of this listed before they add your pack, so keep
permissions to what the pack really needs.

## More than one pack

One repository can hold several packs, each in its own folder with its own
files. Followers name the folder: \`npx vibepack add gh:owner/repo/folder\`.

A pack can bring others with it. List them under \`includes\`:

\`\`\`json
{ "includes": ["../core", "builtin:product-design"] }
\`\`\`

An entry is a built-in pack or a path starting \`./\` or \`../\` to another
pack in the same repository. A pack cannot include one from a different
repository.

## Try it, then share it

\`\`\`bash
npx vibepack add .       # try it on your own machine
npx vibepack publish     # check it and get the line people use to follow it
\`\`\`
`;
}

function safeFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "") || "rules";
}

/** An editable copy of an existing pack: its text as files, the rest in vibepack.json. */
function filesFromPack(
  name: string,
  source: LoadedPack
): { files: Record<string, string>; skillDirs: Array<[string, string]>; leftOut: string[] } {
  const files: Record<string, string> = {};
  const manifest: PackManifest = {
    schemaVersion: 1,
    name,
    version: "0.1.0",
    description: source.manifest.description ?? "One line saying what this pack is for."
  };
  if (source.manifest.tags?.length) manifest.tags = source.manifest.tags;
  if (source.manifest.compatibility) manifest.compatibility = source.manifest.compatibility;

  if (source.rules.length) {
    const single = source.rules.length === 1;
    const used = new Set<string>();
    manifest.rules = source.rules.map((rule, idx) => {
      let file = single ? "rules.md" : `rules/${safeFileName(rule.id)}.md`;
      if (used.has(file)) file = `rules/${safeFileName(rule.id)}-${idx}.md`;
      used.add(file);
      files[file] = `${rule.content.trim()}\n`;
      return { id: single ? name : rule.id, file, ...(rule.harnesses ? { harnesses: rule.harnesses } : {}) };
    });
  }
  for (const g of source.guidance) {
    const rel = g.relativePath.split(/[\\/]+/).filter((part) => part && part !== "." && part !== "..").join("/");
    if (!rel) continue;
    files[`guidance/${rel}`] = g.sourcePath ? fs.readFileSync(g.sourcePath, "utf8") : (g.content ?? "");
  }
  if (source.mcps.length) manifest.mcps = source.mcps;
  if (source.guardrails) manifest.guardrails = source.guardrails;
  if (source.prerequisites.length) manifest.prerequisites = source.prerequisites;
  // The copy lives somewhere else. It keeps built-in includes, and neighbours on this
  // disk by their full path. Neighbours in someone else's repository cannot be included
  // from outside it, so those are reported for the author to follow separately.
  const leftOut: string[] = [];
  const kept: string[] = [];
  const anywhere = { homeDir: os.homedir(), packsCacheDir: "" };
  for (const entry of source.manifest.includes ?? []) {
    const id = resolveInclude(source, entry, anywhere).id;
    if (id.startsWith("gh:")) leftOut.push(id);
    else kept.push(id);
  }
  if (kept.length) manifest.includes = kept;

  files["vibepack.json"] = `${JSON.stringify(manifest, null, 2)}\n`;
  files["README.md"] = readme(name, source.id);
  return { files, skillDirs: source.skills.map((s) => [safeFileName(s.name), s.sourceDir]), leftOut };
}

/** Creates a starter pack in a new folder named after the pack. */
export function runNew(name: string, options?: { cwd?: string; from?: LoadedPack }): NewPackResult {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(
      `"${name}" is not a usable pack name. Use lowercase letters, numbers and hyphens, for example my-pack.`
    );
  }
  const dir = path.resolve(options?.cwd ?? process.cwd(), name);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    throw new Error(`${dir} already exists and is not empty. Choose another name or an empty folder.`);
  }

  const copied = options?.from ? filesFromPack(name, options.from) : undefined;
  const files = copied?.files ?? starterFiles(name);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const written = Object.keys(files);
  for (const [skillName, sourceDir] of copied?.skillDirs ?? []) {
    fs.cpSync(sourceDir, path.join(dir, "skills", skillName), { recursive: true });
    written.push(`skills/${skillName}/SKILL.md`);
  }
  const git = runCommand("git", ["init", "--quiet", dir]);
  return {
    dir,
    files: written.sort(),
    basedOn: options?.from?.id,
    gitInitialized: git.ok,
    ...(copied?.leftOut.length ? { leftOut: copied.leftOut } : {})
  };
}

export function formatNewReport(result: NewPackResult): string {
  const name = path.basename(result.dir);
  const what = (file: string): string => {
    if (file === "README.md") return "explains the parts of a pack, with examples";
    if (file === "vibepack.json") return "the pack's name, version and description, plus MCP servers and permissions";
    if (file.startsWith("skills/")) return "instructions for one kind of task, loaded when it matches";
    if (file.startsWith("guidance/")) return "longer notes agents read when a rule points to them";
    return "instructions agents read every session";
  };
  const rows: Array<[string, string]> = result.files.map((file) => [file, what(file)]);
  const width = Math.max(...rows.map(([file]) => file.length));
  return [
    result.basedOn ? `Created ${result.dir} as a copy of ${result.basedOn}` : `Created ${result.dir}`,
    "",
    ...rows.map(([file, what]) => `  ${file.padEnd(width)}  ${what}`),
    "",
    result.basedOn
      ? "It is yours to change. Credit the original and check its licence before you publish. Then:"
      : "Edit or delete the examples, then:",
    `  cd ${name}`,
    "  npx vibepack add .     (try it on your own machine)",
    "  npx vibepack publish   (check it and get the line people use to follow it)",
    ...(result.leftOut?.length
      ? [
          "",
          "The original also included packs from its own repository. A copy cannot include those, so follow them separately:",
          ...result.leftOut.map((ref) => `  npx vibepack add ${ref}`)
        ]
      : []),
    ...(result.gitInitialized ? [] : ["", "git was not available, so the folder is not a repository yet."])
  ].join("\n");
}
