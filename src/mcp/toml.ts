import type { CompiledMcpLauncher } from "./resolver.js";

function tomlQuote(value: string): string {
  return JSON.stringify(value);
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlQuote(key);
}

function parseSectionHeader(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || trimmed.startsWith("[[")) return null;
  const closeIdx = trimmed.indexOf("]");
  if (closeIdx === -1) return null;
  return trimmed.slice(1, closeIdx).trim();
}

function matchesMcpSection(sectionName: string, mcpName: string): boolean {
  const bare = `mcp_servers.${mcpName}`;
  const quoted = `mcp_servers.${tomlQuote(mcpName)}`;
  return (
    sectionName === bare ||
    sectionName === quoted ||
    sectionName.startsWith(`${bare}.`) ||
    sectionName.startsWith(`${quoted}.`)
  );
}

export function renderCodexMcpBlock(name: string, launcher: CompiledMcpLauncher): string {
  const header = `[mcp_servers.${tomlKey(name)}]`;
  const lines: string[] = [header];

  if (launcher.kind === "http") {
    lines.push(`url = ${tomlQuote(launcher.url)}`);
  } else {
    lines.push(`command = ${tomlQuote(launcher.command)}`);
    lines.push(`args = [${launcher.args.map(tomlQuote).join(", ")}]`);
  }

  if (launcher.envVars && launcher.envVars.length > 0) {
    lines.push(`env_vars = [${launcher.envVars.map(tomlQuote).join(", ")}]`);
  }

  if (launcher.env && Object.keys(launcher.env).length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${tomlKey(name)}.env]`);
    for (const [k, v] of Object.entries(launcher.env)) {
      lines.push(`${tomlKey(k)} = ${tomlQuote(v)}`);
    }
  }

  return lines.join("\n");
}

interface ParsedSection {
  header: string | null;
  lines: string[];
}

function splitSections(tomlText: string): ParsedSection[] {
  const lines = tomlText.replace(/\r\n/g, "\n").split("\n");
  const sections: ParsedSection[] = [{ header: null, lines: [] }];

  for (const line of lines) {
    const header = parseSectionHeader(line);
    if (header !== null) {
      sections.push({ header, lines: [line] });
    } else {
      sections[sections.length - 1].lines.push(line);
    }
  }
  return sections;
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const copy = [...lines];
  while (copy.length > 0 && copy[copy.length - 1].trim() === "") {
    copy.pop();
  }
  return copy;
}

/**
 * Surgically upserts managed [mcp_servers.<name>] sections and removes pruned ones
 * from Codex's config.toml without touching comments or unmanaged sections.
 */
export function upsertCodexConfigToml(
  existingToml: string,
  desired: Record<string, CompiledMcpLauncher>,
  removeNames: string[]
): { content: string; added: string[]; updated: string[]; removed: string[] } {
  const sections = splitSections(existingToml);
  const toRemove = new Set(removeNames.filter((n) => !(n in desired)));
  const desiredNames = Object.keys(desired);

  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];

  // Track which desired MCPs already exist in the file
  const existingBlocks = new Map<string, string>();
  for (const name of desiredNames) {
    const matching = sections.filter(
      (s) => s.header !== null && matchesMcpSection(s.header, name)
    );
    if (matching.length > 0) {
      const normalized = matching
        .map((s) => trimTrailingBlankLines(s.lines).join("\n"))
        .join("\n\n");
      existingBlocks.set(name, normalized);
    }
  }

  const keptSections: ParsedSection[] = [];
  const inserted = new Set<string>();

  for (const section of sections) {
    if (section.header === null) {
      keptSections.push(section);
      continue;
    }

    // Check if this section belongs to a removed MCP
    let matchedRemove: string | null = null;
    for (const rem of toRemove) {
      if (matchesMcpSection(section.header, rem)) {
        matchedRemove = rem;
        break;
      }
    }
    if (matchedRemove) {
      if (!removed.includes(matchedRemove)) removed.push(matchedRemove);
      continue;
    }

    // Check if this section belongs to a desired MCP
    let matchedDesired: string | null = null;
    for (const name of desiredNames) {
      if (matchesMcpSection(section.header, name)) {
        matchedDesired = name;
        break;
      }
    }

    if (matchedDesired) {
      // Preserve child .tools.* tables on the managed server if the user has interactive approvals there
      const bareTools = `mcp_servers.${matchedDesired}.tools.`;
      const quotedTools = `mcp_servers.${tomlQuote(matchedDesired)}.tools.`;
      if (section.header.startsWith(bareTools) || section.header.startsWith(quotedTools)) {
        keptSections.push(section);
        continue;
      }

      if (!inserted.has(matchedDesired)) {
        const rendered = renderCodexMcpBlock(matchedDesired, desired[matchedDesired]);
        const prev = existingBlocks.get(matchedDesired);
        if (prev !== rendered) {
          updated.push(matchedDesired);
        }
        keptSections.push({
          header: `mcp_servers.${tomlKey(matchedDesired)}`,
          lines: rendered.split("\n")
        });
        inserted.add(matchedDesired);
      }
      continue;
    }

    keptSections.push(section);
  }

  for (const name of desiredNames) {
    if (!inserted.has(name)) {
      const rendered = renderCodexMcpBlock(name, desired[name]);
      keptSections.push({
        header: `mcp_servers.${tomlKey(name)}`,
        lines: rendered.split("\n")
      });
      added.push(name);
    }
  }

  const parts: string[] = [];
  for (const sec of keptSections) {
    const cleaned = trimTrailingBlankLines(sec.lines);
    if (cleaned.length === 0) continue;
    parts.push(cleaned.join("\n"));
  }

  const content = parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
  return { content, added, updated, removed };
}

export function parseCodexMcpServer(tomlText: string, name: string): { command?: string; args?: string[]; url?: string } | null {
  const sections = splitSections(tomlText);
  const bare = `mcp_servers.${name}`;
  const quoted = `mcp_servers.${tomlQuote(name)}`;
  const section = sections.find((s) => s.header === bare || s.header === quoted);
  if (!section) return null;

  let command: string | undefined;
  let args: string[] | undefined;
  let url: string | undefined;

  for (const line of section.lines.slice(1)) {
    const trimmed = line.trim();
    const cmdMatch = trimmed.match(/^command\s*=\s*"((?:[^"\\]|\\.)*)"$/);
    if (cmdMatch) {
      command = JSON.parse(`"${cmdMatch[1]}"`) as string;
      continue;
    }
    const urlMatch = trimmed.match(/^url\s*=\s*"((?:[^"\\]|\\.)*)"$/);
    if (urlMatch) {
      url = JSON.parse(`"${urlMatch[1]}"`) as string;
      continue;
    }
    const argsMatch = trimmed.match(/^args\s*=\s*(\[.*\])$/);
    if (argsMatch) {
      try {
        args = JSON.parse(argsMatch[1]) as string[];
      } catch {
        // ignore non-JSON TOML arrays
      }
    }
  }

  return { command, args, url };
}
