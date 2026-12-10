import type { AgentMode, CommandGuardrail, GuardrailPolicy } from "../types.js";

export interface CompiledAgyPermissions {
  agentMode: AgentMode;
  allow: string[];
  ask: string[];
  deny: string[];
}

export interface CompiledClaudePermissions {
  defaultMode: "auto" | "acceptEdits" | "default";
  allow: string[];
  ask: string[];
  deny: string[];
}

function dedupe(items: string[]): string[] {
  return Array.from(new Set(items));
}

function expandCmdPrefixes(tokens: Array<string | string[]>): string[][] {
  let results: string[][] = [[]];
  for (const token of tokens) {
    if (Array.isArray(token)) {
      const next: string[][] = [];
      for (const prefix of results) {
        for (const variant of token) {
          next.push([...prefix, variant]);
        }
      }
      results = next;
    } else {
      for (const prefix of results) {
        prefix.push(token);
      }
    }
  }
  return results;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileAgyGuardrail(rule: CommandGuardrail): string[] {
  const prefixes = expandCmdPrefixes(rule.cmd);
  const out: string[] = [];

  for (const prefix of prefixes) {
    const joined = prefix.join(" ");
    if (rule.withAnyFlag && rule.withAnyFlag.length > 0) {
      for (const flag of rule.withAnyFlag) {
        out.push(`command(${joined} ${flag})`);
      }
      const flagAlt = rule.withAnyFlag.map(escapeRegex).join("|");
      // Antigravity evaluates per-token regexes, so cover 1 and 2 intervening args
      out.push(`command(regex:${escapeRegex(joined)} .* (${flagAlt}))`);
      out.push(`command(regex:${escapeRegex(joined)} .* .* (${flagAlt}))`);
    } else {
      out.push(`command(${joined})`);
      if (rule.allowColonSuffix) {
        out.push(`command(regex:${escapeRegex(joined)}:[a-zA-Z0-9_-]+)`);
      }
    }
  }
  return out;
}

function compileClaudeGuardrail(rule: CommandGuardrail): string[] {
  const prefixes = expandCmdPrefixes(rule.cmd);
  const out: string[] = [];

  for (const prefix of prefixes) {
    const joined = prefix.join(" ");
    if (rule.withAnyFlag && rule.withAnyFlag.length > 0) {
      for (const flag of rule.withAnyFlag) {
        if (flag.startsWith("--")) {
          out.push(`Bash(${joined} *${flag}*)`);
        } else {
          out.push(`Bash(${joined} ${flag} *)`);
          out.push(`Bash(${joined} * ${flag} *)`);
        }
      }
    } else {
      out.push(`Bash(${joined} *)`);
      if (rule.allowColonSuffix) {
        out.push(`Bash(${joined}:*)`);
      }
    }
  }
  return out;
}

function toStarlarkToken(token: string | string[]): string {
  if (Array.isArray(token)) {
    return `[${token.map((t) => JSON.stringify(t)).join(", ")}]`;
  }
  return JSON.stringify(token);
}

function compileCodexGuardrail(rule: CommandGuardrail, decision: "allow" | "prompt" | "forbidden"): string[] {
  const out: string[] = [];
  if (rule.withAnyFlag && rule.withAnyFlag.length > 0) {
    for (const prefix of expandCmdPrefixes(rule.cmd)) {
      for (const flag of rule.withAnyFlag) {
        const pattern = [...prefix, flag].map((t) => JSON.stringify(t)).join(", ");
        out.push(`prefix_rule(pattern=[${pattern}], decision=${JSON.stringify(decision)})`);
      }
    }
    return out;
  }

  const pattern = rule.cmd.map(toStarlarkToken).join(", ");
  out.push(`prefix_rule(pattern=[${pattern}], decision=${JSON.stringify(decision)})`);
  return out;
}

function toClaudeMcpPattern(pattern: string): string {
  const idx = pattern.indexOf("/");
  if (idx === -1) {
    return `mcp__${pattern}__*`;
  }
  const server = pattern.slice(0, idx);
  const tool = pattern.slice(idx + 1);
  return `mcp__${server}__${tool}`;
}

export function compileAgyPermissions(policy: GuardrailPolicy): CompiledAgyPermissions {
  const allow: string[] = [];
  for (const mcp of policy.allowMcp ?? []) {
    allow.push(`mcp(${mcp})`);
  }
  for (const rule of policy.allow ?? []) {
    allow.push(...compileAgyGuardrail(rule));
  }
  const ask: string[] = [];
  for (const mcp of policy.askMcp ?? []) {
    ask.push(`mcp(${mcp})`);
  }
  for (const rule of policy.ask ?? []) {
    ask.push(...compileAgyGuardrail(rule));
  }
  const deny: string[] = [];
  for (const mcp of policy.denyMcp ?? []) {
    deny.push(`mcp(${mcp})`);
  }
  for (const rule of policy.deny ?? []) {
    deny.push(...compileAgyGuardrail(rule));
  }

  return {
    agentMode: policy.mode ?? "auto",
    allow: dedupe(allow),
    ask: dedupe(ask),
    deny: dedupe(deny)
  };
}

export function compileClaudePermissions(policy: GuardrailPolicy): CompiledClaudePermissions {
  const allow: string[] = [];
  if (policy.allowNativeWeb) {
    allow.push("WebSearch", "WebFetch");
  }
  for (const mcp of policy.allowMcp ?? []) {
    allow.push(toClaudeMcpPattern(mcp));
  }
  for (const rule of policy.allow ?? []) {
    allow.push(...compileClaudeGuardrail(rule));
  }
  const ask: string[] = [];
  for (const mcp of policy.askMcp ?? []) {
    ask.push(toClaudeMcpPattern(mcp));
  }
  for (const rule of policy.ask ?? []) {
    ask.push(...compileClaudeGuardrail(rule));
  }
  const deny: string[] = [];
  for (const mcp of policy.denyMcp ?? []) {
    deny.push(toClaudeMcpPattern(mcp));
  }
  for (const rule of policy.deny ?? []) {
    deny.push(...compileClaudeGuardrail(rule));
  }

  const mode = policy.mode ?? "auto";
  const defaultMode: "auto" | "acceptEdits" | "default" =
    mode === "accept-edits" ? "acceptEdits" : mode;

  return {
    defaultMode,
    allow: dedupe(allow),
    ask: dedupe(ask),
    deny: dedupe(deny)
  };
}

export function compileCodexRules(policy: GuardrailPolicy): string {
  const lines: string[] = [
    "# Managed by vibepack. Do not edit manually; run `npx vibepack sync`.",
    "# Written as a regular file because Codex ignores symlinked .rules files.",
    "# Preserves ~/.codex/rules/default.rules for machine-local approvals.",
    ""
  ];

  const allowLines = dedupe((policy.allow ?? []).flatMap((r) => compileCodexGuardrail(r, "allow")));
  const promptLines = dedupe((policy.ask ?? []).flatMap((r) => compileCodexGuardrail(r, "prompt")));
  const denyLines = dedupe((policy.deny ?? []).flatMap((r) => compileCodexGuardrail(r, "forbidden")));

  if (allowLines.length > 0) {
    lines.push("# Trusted exceptions");
    lines.push(...allowLines);
    lines.push("");
  }

  if (promptLines.length > 0) {
    lines.push("# Safety prompts (strictest decision wins)");
    lines.push(...promptLines);
    lines.push("");
  }

  if (denyLines.length > 0) {
    lines.push("# Hard blocks");
    lines.push(...denyLines);
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
