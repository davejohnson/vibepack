export type HarnessId = "agy" | "claude" | "codex";

export const ALL_HARNESSES: readonly HarnessId[] = ["agy", "claude", "codex"] as const;

export type AgentMode = "auto" | "accept-edits" | "default";

export type McpTransport = "npm" | "pypi" | "command" | "http";

export interface McpSpec {
  /** Logical name registered in each harness (e.g. "fetch", "context7") */
  name: string;
  /** How this MCP server is distributed/launched */
  transport: McpTransport;
  /** npm package name (transport="npm") or PyPI package name (transport="pypi") */
  package?: string;
  /** Version constraint or "latest" (resolved & pinned in lockfile) */
  version?: string;
  /** Executable command for transport="command", or optional custom binary name */
  command?: string;
  /** Extra arguments passed to the MCP server */
  args?: string[];
  /** Remote URL for transport="http" */
  url?: string;
  /** Environment variable names required at runtime (never store secret values here) */
  envVars?: string[];
  /** Static non-secret env vars if needed */
  env?: Record<string, string>;
  /** Target harnesses (defaults to all detected harnesses) */
  harnesses?: HarnessId[];
  /** Skip installing in harnesses that already provide this native capability (e.g. "web-fetch") */
  skipIfNative?: Array<"web-fetch" | "web-search">;
  /** Force install even if the harness has a native equivalent */
  forceAll?: boolean;
  /** Optional human description */
  description?: string;
}

export interface PinnedMcp {
  name: string;
  transport: McpTransport;
  package?: string;
  resolvedVersion?: string;
  command?: string;
  args?: string[];
  url?: string;
  envVars?: string[];
  env?: Record<string, string>;
  harnesses?: HarnessId[];
  skipIfNative?: Array<"web-fetch" | "web-search">;
  forceAll?: boolean;
  sourcePack: string;
}

export interface CommandGuardrail {
  /** Command prefix tokens, e.g. ["git", "push"] or ["gh", "pr", ["view", "list"]] */
  cmd: Array<string | string[]>;
  /** Match only when any of these flags/args appear anywhere after the prefix */
  withAnyFlag?: string[];
  /** Optional regex for arg suffixes (e.g. npm run test:*) */
  allowColonSuffix?: boolean;
}

export interface GuardrailPolicy {
  /** Desired default mode across harnesses (defaults to "auto") */
  mode?: AgentMode;
  /** Explicit prompts even when auto mode is enabled */
  ask?: CommandGuardrail[];
  /** Hard blocks */
  deny?: CommandGuardrail[];
  /** Trusted command/tool exceptions that classifiers or sandboxes may snag on */
  allow?: CommandGuardrail[];
  /** Trusted MCP tool wildcards (e.g. "fetch/*", "hypervibe/*") */
  allowMcp?: string[];
  /** MCP tool patterns that should always prompt (overrides allowMcp; e.g. "hypervibe/hv_deploy") */
  askMcp?: string[];
  /** MCP tool patterns that should be hard-blocked */
  denyMcp?: string[];
  /** Allow native web search/fetch tools where supported */
  allowNativeWeb?: boolean;
  /**
   * Let sandboxed agent commands reach the network, for unattended work that
   * pushes, fetches or installs packages. Off by default. Only your own config
   * or profile can turn it on; packs cannot. Applies to Codex.
   */
  sandboxNetwork?: boolean;
}

export interface RuleFragment {
  id: string;
  title?: string;
  content: string;
  /** Restrict rule fragment to specific harnesses if omitted applies to all */
  harnesses?: HarnessId[];
}

export interface SkillEntry {
  name: string;
  /** Absolute path to the directory containing SKILL.md */
  sourceDir: string;
  /** Source pack identifier */
  sourcePack: string;
}

export interface GuidanceEntry {
  /** Relative path under ~/.agents/guidance, e.g. "bug-fixes.md" */
  relativePath: string;
  /** Absolute path on disk OR inline content */
  sourcePath?: string;
  content?: string;
  sourcePack: string;
}

export interface PrerequisiteSpec {
  cmd: string;
  required?: boolean;
  purpose?: string;
  /** Verify visible on standard non-login PATH (important for MCP hosts like uvx) */
  checkNonLoginPath?: boolean;
  installHint?: {
    macos?: string;
    linux?: string;
  };
}

export interface PackCompatibility {
  harnesses?: HarnessId[];
  /** Optional model versions this pack was tuned/tested against (seam for future model pinning) */
  testedModels?: Record<string, string>;
}

export interface PackManifest {
  schemaVersion?: 1;
  name: string;
  version: string;
  description?: string;
  tags?: string[];
  compatibility?: PackCompatibility;
  rules?: Array<{
    id?: string;
    file?: string;
    content?: string;
    harnesses?: HarnessId[];
  }>;
  /** Directory relative to pack root containing skill subdirectories with SKILL.md */
  skillsDir?: string;
  /** Directory relative to pack root containing guidance markdown files */
  guidanceDir?: string;
  /** Inline guidance files (used by built-in packs) */
  guidance?: Array<{
    relativePath: string;
    content: string;
  }>;
  mcps?: McpSpec[];
  guardrails?: GuardrailPolicy;
  prerequisites?: PrerequisiteSpec[];
  /**
   * Other packs this one brings with it. Each entry is `builtin:<name>` or a
   * path starting `./` or `../` to a pack in the same repository. A pack
   * cannot include a pack from another repository: followers add that
   * themselves, so following one pack never installs a second source.
   */
  includes?: string[];
}

export interface LoadedPack {
  id: string;
  source: string;
  manifest: PackManifest;
  rootDir?: string;
  /** Top of the repository checkout this pack was read from (GitHub packs). */
  repoDir?: string;
  commit?: string;
  /** The pack whose `includes` brought this one in, when it was not asked for directly. */
  includedBy?: string;
  rules: RuleFragment[];
  skills: SkillEntry[];
  guidance: GuidanceEntry[];
  mcps: McpSpec[];
  guardrails?: GuardrailPolicy;
  prerequisites: PrerequisiteSpec[];
}

export interface ProfileOverride {
  /** Optional human description (e.g. "Mac dev machine", "Spark user-like box") */
  description?: string;
  /** Override default agent mode for this profile */
  mode?: AgentMode;
  /** Additional pack references appended to base packs */
  packs?: string[];
  /** Base pack references to exclude in this profile */
  excludePacks?: string[];
  /** Additional or overriding MCP servers for this profile (overrides base/pack by name) */
  mcps?: McpSpec[];
  /** MCP server names to exclude in this profile (excludes from base and packs) */
  excludeMcps?: string[];
  /** Additional or overriding guardrails for this profile */
  guardrails?: GuardrailPolicy;
  /** Profile-specific rules (appended after base personalRules unless replacePersonalRules is true) */
  personalRules?: string;
  /** If true, omit base personalRules and use only this profile's personalRules */
  replacePersonalRules?: boolean;
  /** Override target harness allowlist for this profile */
  harnesses?: HarnessId[];
}

export interface UserConfig {
  schemaVersion: 1;
  /** Default agent mode across all harnesses */
  mode: AgentMode;
  /** Ordered list of pack references: builtin:<name>, gh:<owner/repo>[@ref], local:<path> */
  packs: string[];
  /** Additional user-level MCP servers synced across all harnesses */
  mcps?: McpSpec[];
  /** User-level guardrail additions or overrides */
  guardrails?: GuardrailPolicy;
  /** Personal rules appended after all packs */
  personalRules?: string;
  /** Optional target harness allowlist (defaults to all detected) */
  harnesses?: HarnessId[];
  /** Named machine/environment profile overrides (e.g. "mac", "spark") */
  profiles?: Record<string, ProfileOverride>;
  /** Optional GitHub repo (e.g. "davejohnson/my-vibepack") for multi-machine push/pull */
  remote?: {
    repo: string;
    branch?: string;
  };
}

export interface LockedPack {
  source: string;
  version: string;
  commit?: string;
  updatedAt: string;
}

export interface LockedMcp {
  transport: McpTransport;
  package?: string;
  version: string;
  resolvedAt: string;
}

export interface Lockfile {
  schemaVersion: 1;
  packs: Record<string, LockedPack>;
  mcps: Record<string, LockedMcp>;
}

export interface HarnessManagedState {
  mcpNames: string[];
  permissionAllow: string[];
  permissionAsk: string[];
  permissionDeny: string[];
  skillNames: string[];
}

export interface ManagedState {
  schemaVersion: 1;
  lastSyncedAt: string;
  /** Machine-local active profile name (never synced to remote repo) */
  activeProfile?: string;
  harnesses: Partial<Record<HarnessId, HarnessManagedState>>;
  sharedSkills: string[];
  sharedGuidance: string[];
}

export interface ComposedVibe {
  mode: AgentMode;
  packs: LoadedPack[];
  rulesByHarness: Record<HarnessId, string>;
  skills: SkillEntry[];
  guidance: GuidanceEntry[];
  mcps: McpSpec[];
  guardrails: Required<
    Pick<GuardrailPolicy, "mode" | "allow" | "ask" | "deny" | "allowMcp" | "askMcp" | "denyMcp" | "allowNativeWeb" | "sandboxNetwork">
  >;
  prerequisites: PrerequisiteSpec[];
}
