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

// A quoted name can hold anything, such as the folder path in [projects."/Users/me/app"].
const HEADER_NAME = String.raw`(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')`;
const SECTION_HEADER = new RegExp(String.raw`^\s*\[\[?\s*${HEADER_NAME}(?:\s*\.\s*${HEADER_NAME})*\s*\]\]?\s*(#.*)?$`);

/** Index of the first `[section]` header line, or lines.length when there is none. */
function firstSectionIndex(lines: string[]): number {
  for (let i = 0; i < lines.length; i += 1) {
    // A real header such as [tui] or [[plugins]]; not a line of a multi-line array value.
    if (SECTION_HEADER.test(lines[i])) return i;
  }
  return lines.length;
}

function topLevelKeyPattern(key: string): RegExp {
  return new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(.*)$`);
}

/** Reads a top-level (before any section) string value, or null when the key is absent or not a plain string. */
export function readTopLevelTomlString(tomlText: string, key: string): string | null {
  const lines = tomlText.split("\n");
  const end = firstSectionIndex(lines);
  const pattern = topLevelKeyPattern(key);
  for (let i = 0; i < end; i += 1) {
    const match = pattern.exec(lines[i]);
    if (!match) continue;
    const raw = match[1].replace(/\s+#.*$/, "").trim();
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** True when the key appears at the top level at all, whatever its value. */
export function hasTopLevelTomlKey(tomlText: string, key: string): boolean {
  const lines = tomlText.split("\n");
  const end = firstSectionIndex(lines);
  const pattern = topLevelKeyPattern(key);
  return lines.slice(0, end).some((line) => pattern.test(line));
}

/**
 * Adds `key = "value"` to the top level of a TOML document when the key is not
 * there yet. An existing value is the user's choice and is left untouched.
 */
export function addTopLevelTomlString(
  tomlText: string,
  key: string,
  value: string
): { content: string; added: boolean } {
  if (hasTopLevelTomlKey(tomlText, key)) return { content: tomlText, added: false };
  const lines = tomlText.split("\n");
  const end = firstSectionIndex(lines);
  // Insert after the last non-blank top-level line so the key stays grouped with its neighbours.
  let insertAt = end;
  while (insertAt > 0 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  const entry = `${tomlKey(key)} = ${tomlQuote(value)}`;
  const before = lines.slice(0, insertAt);
  const after = lines.slice(insertAt);
  const needsGap = end < lines.length && after[0] !== undefined && after[0].trim() !== "";
  const next = [...before, entry, ...(needsGap ? [""] : []), ...after];
  let content = next.join("\n");
  if (!content.endsWith("\n")) content += "\n";
  return { content, added: true };
}

/** Line range [start, end) of the body of `[table]`, or null when the table is absent. */
function tableBody(lines: string[], table: string): { start: number; end: number } | null {
  const header = new RegExp(`^\\s*\\[${table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*(#.*)?$`);
  const at = lines.findIndex((line) => header.test(line));
  if (at === -1) return null;
  let end = at + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end += 1;
  return { start: at + 1, end };
}

/** Reads a boolean from `[table]`, or null when the table or key is absent or the value is not a boolean. */
export function readTomlTableBoolean(tomlText: string, table: string, key: string): boolean | null {
  const lines = tomlText.split("\n");
  const body = tableBody(lines, table);
  if (!body) return null;
  const pattern = topLevelKeyPattern(key);
  for (let i = body.start; i < body.end; i += 1) {
    const match = pattern.exec(lines[i]);
    if (!match) continue;
    const raw = match[1].replace(/\s+#.*$/, "").trim();
    return raw === "true" ? true : raw === "false" ? false : null;
  }
  return null;
}

/**
 * Adds `key = value` under `[table]` when the key is not there yet, creating
 * the table at the end if needed. An existing value is the user's choice and
 * is left untouched.
 */
export function addTomlTableBoolean(
  tomlText: string,
  table: string,
  key: string,
  value: boolean
): { content: string; added: boolean } {
  const lines = tomlText.split("\n");
  const body = tableBody(lines, table);
  const entry = `${tomlKey(key)} = ${value}`;
  if (!body) {
    const base = tomlText.trimEnd();
    return { content: `${base}${base ? "\n\n" : ""}[${table}]\n${entry}\n`, added: true };
  }
  const pattern = topLevelKeyPattern(key);
  if (lines.slice(body.start, body.end).some((line) => pattern.test(line))) return { content: tomlText, added: false };
  let insertAt = body.end;
  while (insertAt > body.start && lines[insertAt - 1].trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, entry);
  return { content: lines.join("\n"), added: true };
}
