import type { GuardrailPolicy, McpSpec, ProfileOverride, UserConfig } from "./types.js";

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidProfileName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.toLowerCase() === "default") {
    return false;
  }
  return PROFILE_NAME_PATTERN.test(trimmed);
}

export function assertValidProfileName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Profile name cannot be empty.");
  }
  if (trimmed.toLowerCase() === "default") {
    throw new Error(`"default" is reserved for the shared base config without a profile.`);
  }
  if (!PROFILE_NAME_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid profile name "${name}". Use 1-64 letters, numbers, dots, underscores, or hyphens (starting with a letter or number).`
    );
  }
  return trimmed;
}

export function listProfileNames(config: UserConfig): string[] {
  return Object.keys(config.profiles ?? {}).sort((a, b) => a.localeCompare(b));
}

export function resolveActiveProfile(
  requestedProfile: string | null | undefined,
  stateProfile: string | undefined
): string | undefined {
  if (requestedProfile === null) {
    return undefined;
  }
  if (typeof requestedProfile === "string") {
    const trimmed = requestedProfile.trim();
    if (!trimmed || trimmed.toLowerCase() === "default") {
      return undefined;
    }
    return assertValidProfileName(trimmed);
  }
  return stateProfile;
}

function mergeGuardrails(
  base?: GuardrailPolicy,
  override?: GuardrailPolicy
): GuardrailPolicy | undefined {
  if (!base && !override) return undefined;
  if (!override) return base;
  if (!base) return override;

  return {
    mode: override.mode ?? base.mode,
    allow: [...(base.allow ?? []), ...(override.allow ?? [])],
    ask: [...(base.ask ?? []), ...(override.ask ?? [])],
    deny: [...(base.deny ?? []), ...(override.deny ?? [])],
    allowMcp: Array.from(new Set([...(base.allowMcp ?? []), ...(override.allowMcp ?? [])])),
    askMcp: Array.from(new Set([...(base.askMcp ?? []), ...(override.askMcp ?? [])])),
    denyMcp: Array.from(new Set([...(base.denyMcp ?? []), ...(override.denyMcp ?? [])])),
    allowNativeWeb:
      override.allowNativeWeb !== undefined ? override.allowNativeWeb : base.allowNativeWeb,
    sandboxNetwork:
      override.sandboxNetwork !== undefined ? override.sandboxNetwork : base.sandboxNetwork
  };
}

function mergePersonalRules(
  base: string | undefined,
  profile: ProfileOverride
): string | undefined {
  if (profile.replacePersonalRules) {
    return profile.personalRules?.trim() || undefined;
  }
  const parts = [base?.trim(), profile.personalRules?.trim()].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export interface EffectiveConfigResult {
  config: UserConfig;
  profileName?: string;
  excludeMcps: Set<string>;
  /** Packs the active profile leaves out, even when another pack includes them. */
  excludePacks: Set<string>;
}

export function resolveEffectiveConfig(
  config: UserConfig,
  profileName?: string
): EffectiveConfigResult {
  if (!profileName) {
    return {
      config,
      profileName: undefined,
      excludeMcps: new Set<string>(),
      excludePacks: new Set<string>()
    };
  }

  const profile = config.profiles?.[profileName];
  if (!profile) {
    const available = listProfileNames(config);
    const hint =
      available.length > 0
        ? `Available profiles: ${available.join(", ")}.`
        : "No profiles are defined in config.json yet.";
    throw new Error(
      `Profile "${profileName}" is not defined in config.json. ${hint} Run \`npx vibepack profile use <name>\` or \`npx vibepack profile use default\`.`
    );
  }

  const excludePacks = new Set(profile.excludePacks ?? []);
  const packs: string[] = [];
  const seenPacks = new Set<string>();
  for (const pack of config.packs) {
    if (excludePacks.has(pack) || seenPacks.has(pack)) continue;
    seenPacks.add(pack);
    packs.push(pack);
  }
  for (const pack of profile.packs ?? []) {
    if (seenPacks.has(pack)) continue;
    seenPacks.add(pack);
    packs.push(pack);
  }

  const excludeMcps = new Set(profile.excludeMcps ?? []);
  const mcpMap = new Map<string, McpSpec>();
  for (const mcp of config.mcps ?? []) {
    if (excludeMcps.has(mcp.name)) continue;
    mcpMap.set(mcp.name, mcp);
  }
  for (const mcp of profile.mcps ?? []) {
    // Explicit profile MCP overrides base/pack and cancels an exclusion of the same name
    excludeMcps.delete(mcp.name);
    mcpMap.set(mcp.name, mcp);
  }

  const effective: UserConfig = {
    ...config,
    mode: profile.mode ?? config.mode,
    packs,
    mcps: Array.from(mcpMap.values()),
    guardrails: mergeGuardrails(config.guardrails, profile.guardrails),
    personalRules: mergePersonalRules(config.personalRules, profile),
    harnesses: profile.harnesses ?? config.harnesses
  };

  return {
    config: effective,
    profileName,
    excludeMcps,
    excludePacks
  };
}

export function collectAllReferencedPacks(config: UserConfig): Set<string> {
  const refs = new Set<string>(config.packs);
  for (const profile of Object.values(config.profiles ?? {})) {
    for (const pack of profile.packs ?? []) {
      refs.add(pack);
    }
  }
  return refs;
}

export function collectAllReferencedMcpSpecs(config: UserConfig): McpSpec[] {
  const specs: McpSpec[] = [...(config.mcps ?? [])];
  for (const profile of Object.values(config.profiles ?? {})) {
    specs.push(...(profile.mcps ?? []));
  }
  return specs;
}
