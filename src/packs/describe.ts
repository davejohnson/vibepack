import type { LoadedPack } from "../types.js";

export interface PackContentLine {
  label: string;
  detail: string;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Plain-language summary of everything a pack puts on a machine.
 * Shared by `vibepack publish` and the site so authors and followers
 * read the same packing list.
 */
export function describePackContents(pack: LoadedPack): PackContentLine[] {
  const lines: PackContentLine[] = [];
  if (pack.manifest.includes?.length) {
    lines.push({ label: "Includes", detail: joinList(pack.manifest.includes) });
  }
  if (pack.rules.length) {
    lines.push({ label: "Rules", detail: `${plural(pack.rules.length, "set", "sets")} of standing instructions` });
  }
  if (pack.skills.length) {
    lines.push({ label: "Skills", detail: joinList(pack.skills.map((s) => s.name)) });
  }
  if (pack.guidance.length) {
    lines.push({ label: "Guidance", detail: joinList(pack.guidance.map((g) => g.relativePath)) });
  }
  if (pack.mcps.length) {
    lines.push({
      label: "MCP servers",
      detail: joinList(
        pack.mcps.map((m) => `${m.name} (${m.package ?? m.url ?? m.command ?? m.transport}, version pinned)`)
      )
    });
  }
  const g = pack.guardrails;
  if (g) {
    const parts: string[] = [];
    if (g.mode) parts.push(`turns on ${g.mode} mode`);
    if (g.deny?.length) parts.push(`blocks ${plural(g.deny.length, "command", "commands")}`);
    if (g.ask?.length) parts.push(`asks before ${plural(g.ask.length, "destructive command", "destructive commands")}`);
    if (g.allow?.length) parts.push(`pre-approves ${plural(g.allow.length, "routine command", "routine commands")}`);
    if (g.allowMcp?.length) parts.push(`pre-approves ${plural(g.allowMcp.length, "MCP tool pattern", "MCP tool patterns")}`);
    if (parts.length) lines.push({ label: "Permissions", detail: parts.join("; ") });
  }
  if (pack.prerequisites.length) {
    lines.push({
      label: "Needs",
      detail: joinList(pack.prerequisites.map((p) => (p.required ? p.cmd : `${p.cmd} (optional)`)))
    });
  }
  return lines;
}
