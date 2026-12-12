import { ALL_HARNESSES } from "../types.js";
import type {
  CommandGuardrail,
  ComposedVibe,
  GuidanceEntry,
  HarnessId,
  LoadedPack,
  McpSpec,
  PrerequisiteSpec,
  SkillEntry,
  UserConfig
} from "../types.js";

function composeRulesForHarness(
  packs: LoadedPack[],
  personalRules: string | undefined,
  harness: HarnessId
): string {
  const sections: string[] = [
    "<!-- Managed by vibepack. Edit your packs or ~/.config/vibepack/config.json and run `npx vibepack sync`. -->"
  ];

  for (const pack of packs) {
    for (const frag of pack.rules) {
      if (frag.harnesses && frag.harnesses.length > 0 && !frag.harnesses.includes(harness)) {
        continue;
      }
      if (frag.content.trim()) {
        sections.push(frag.content.trim());
      }
    }
  }

  if (personalRules && personalRules.trim()) {
    sections.push(personalRules.trim());
  }

  return `${sections.join("\n\n")}\n`;
}

export function composeVibe(
  config: UserConfig,
  packs: LoadedPack[],
  options?: { excludeMcps?: ReadonlySet<string> }
): ComposedVibe {
  const excludeMcps = options?.excludeMcps;
  const rulesByHarness = {} as Record<HarnessId, string>;
  for (const harness of ALL_HARNESSES) {
    rulesByHarness[harness] = composeRulesForHarness(packs, config.personalRules, harness);
  }

  // Last pack wins on skill/guidance name collisions
  const skillsMap = new Map<string, SkillEntry>();
  const guidanceMap = new Map<string, GuidanceEntry>();
  const mcpsMap = new Map<string, McpSpec & { sourcePack?: string }>();
  const prereqsMap = new Map<string, PrerequisiteSpec>();

  const allow: CommandGuardrail[] = [];
  const ask: CommandGuardrail[] = [];
  const deny: CommandGuardrail[] = [];
  const allowMcp: string[] = [];
  const askMcp: string[] = [];
  const denyMcp: string[] = [];
  let allowNativeWeb = false;

  for (const pack of packs) {
    for (const skill of pack.skills) {
      skillsMap.set(skill.name, skill);
    }
    for (const guide of pack.guidance) {
      guidanceMap.set(guide.relativePath, guide);
    }
    for (const mcp of pack.mcps) {
      if (excludeMcps?.has(mcp.name)) continue;
      mcpsMap.set(mcp.name, { ...mcp, sourcePack: pack.id });
    }
    for (const prereq of pack.prerequisites) {
      const existing = prereqsMap.get(prereq.cmd);
      prereqsMap.set(prereq.cmd, {
        ...existing,
        ...prereq,
        required: (existing?.required ?? false) || (prereq.required ?? false),
        checkNonLoginPath: (existing?.checkNonLoginPath ?? false) || (prereq.checkNonLoginPath ?? false)
      });
    }

    if (pack.guardrails) {
      allow.push(...(pack.guardrails.allow ?? []));
      ask.push(...(pack.guardrails.ask ?? []));
      deny.push(...(pack.guardrails.deny ?? []));
      allowMcp.push(...(pack.guardrails.allowMcp ?? []));
      askMcp.push(...(pack.guardrails.askMcp ?? []));
      denyMcp.push(...(pack.guardrails.denyMcp ?? []));
      if (pack.guardrails.allowNativeWeb) allowNativeWeb = true;
    }
  }

  // Merge user-level MCP overrides/additions (user config always wins per MCP name)
  for (const userMcp of config.mcps ?? []) {
    const existing = mcpsMap.get(userMcp.name);
    mcpsMap.set(userMcp.name, {
      ...existing,
      ...userMcp,
      sourcePack: "user"
    });
  }

  // Merge user-level guardrails
  if (config.guardrails) {
    allow.push(...(config.guardrails.allow ?? []));
    ask.push(...(config.guardrails.ask ?? []));
    deny.push(...(config.guardrails.deny ?? []));
    allowMcp.push(...(config.guardrails.allowMcp ?? []));
    askMcp.push(...(config.guardrails.askMcp ?? []));
    denyMcp.push(...(config.guardrails.denyMcp ?? []));
    if (config.guardrails.allowNativeWeb !== undefined) {
      allowNativeWeb = config.guardrails.allowNativeWeb;
    }
  }

  const mode = config.guardrails?.mode ?? config.mode ?? "auto";

  return {
    mode,
    packs,
    rulesByHarness,
    skills: Array.from(skillsMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    guidance: Array.from(guidanceMap.values()).sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
    mcps: Array.from(mcpsMap.values()),
    guardrails: {
      mode,
      allow,
      ask,
      deny,
      allowMcp: Array.from(new Set(allowMcp)),
      askMcp: Array.from(new Set(askMcp)),
      denyMcp: Array.from(new Set(denyMcp)),
      allowNativeWeb,
      // Never taken from a pack: widening the sandbox is the user's decision alone.
      sandboxNetwork: config.guardrails?.sandboxNetwork ?? false
    },
    prerequisites: Array.from(prereqsMap.values())
  };
}
