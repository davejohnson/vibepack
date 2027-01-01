package app

import (
	"encoding/json"
	"fmt"
	"io/fs"
)

func jsonUnmarshal(data []byte, out any) error { return json.Unmarshal(data, out) }

type HarnessID = string

var AllHarnesses = []HarnessID{"agy", "claude", "codex"}

type AgentMode = string

type McpSpec struct {
	// Logical name registered in each harness (e.g. "fetch", "context7")
	Name string `json:"name"`
	// How the server is launched: npm, pypi, command or http
	Transport string `json:"transport"`
	// npm or PyPI package name
	Package string `json:"package,omitempty"`
	// Version constraint or "latest" (resolved and pinned in the lockfile)
	Version string `json:"version,omitempty"`
	// Executable for transport "command", or an optional custom binary name
	Command string   `json:"command,omitempty"`
	Args    []string `json:"args,omitzero"`
	URL     string   `json:"url,omitempty"`
	// Environment variable names required at runtime (never secret values)
	EnvVars []string        `json:"envVars,omitzero"`
	Env     Ordered[string] `json:"env,omitzero"`
	// Target harnesses (defaults to all detected harnesses)
	Harnesses []HarnessID `json:"harnesses,omitzero"`
	// Skip harnesses that already provide this capability natively
	SkipIfNative []string `json:"skipIfNative,omitzero"`
	ForceAll     *bool    `json:"forceAll,omitempty"`
	Description  string   `json:"description,omitempty"`
}

type PinnedMcp struct {
	McpSpec
	ResolvedVersion string
	SourcePack      string
}

// CmdToken is one position of a command prefix: a single word, or a list of
// alternatives such as ["view", "list"].
type CmdToken struct {
	Word string
	Alts []string
	Many bool
}

func Word(s string) CmdToken    { return CmdToken{Word: s} }
func Alts(s ...string) CmdToken { return CmdToken{Alts: s, Many: true} }
func Cmd(words ...string) []CmdToken {
	out := make([]CmdToken, len(words))
	for i, w := range words {
		out[i] = Word(w)
	}
	return out
}

func (t CmdToken) MarshalJSON() ([]byte, error) {
	if t.Many {
		return marshalPlain(t.Alts)
	}
	return marshalPlain(t.Word)
}

func (t *CmdToken) UnmarshalJSON(data []byte) error {
	if len(data) > 0 && data[0] == '[' {
		t.Many = true
		return json.Unmarshal(data, &t.Alts)
	}
	if err := json.Unmarshal(data, &t.Word); err != nil {
		return fmt.Errorf("command token must be a string or a list of strings")
	}
	return nil
}

type CommandGuardrail struct {
	// Command prefix tokens, e.g. ["git", "push"] or ["gh", "pr", ["view", "list"]]
	Cmd []CmdToken `json:"cmd"`
	// Match only when any of these flags appears after the prefix
	WithAnyFlag      []string `json:"withAnyFlag,omitzero"`
	AllowColonSuffix *bool    `json:"allowColonSuffix,omitempty"`
}

type GuardrailPolicy struct {
	Mode     AgentMode          `json:"mode,omitempty"`
	Ask      []CommandGuardrail `json:"ask,omitzero"`
	Deny     []CommandGuardrail `json:"deny,omitzero"`
	Allow    []CommandGuardrail `json:"allow,omitzero"`
	AllowMcp []string           `json:"allowMcp,omitzero"`
	AskMcp   []string           `json:"askMcp,omitzero"`
	DenyMcp  []string           `json:"denyMcp,omitzero"`
	// Allow native web search/fetch tools where supported
	AllowNativeWeb *bool `json:"allowNativeWeb,omitempty"`
	// Let sandboxed agent commands reach the network. Off by default. Only the
	// user's own config or profile can turn it on; packs cannot. Applies to Codex.
	SandboxNetwork *bool `json:"sandboxNetwork,omitempty"`
}

type RuleFragment struct {
	ID        string
	Title     string
	Content   string
	Harnesses []HarnessID
}

type SkillEntry struct {
	Name string
	// Absolute path of the directory holding SKILL.md
	SourceDir string
	// Set instead of SourceDir for a skill that ships inside the vibepack binary
	Bundled    fs.FS
	SourcePack string
}

type GuidanceEntry struct {
	// Path under ~/.agents/guidance, e.g. "bug-fixes.md"
	RelativePath string
	SourcePath   string
	Content      string
	HasContent   bool
	SourcePack   string
}

type InstallHint struct {
	Macos string `json:"macos,omitempty"`
	Linux string `json:"linux,omitempty"`
}

type PrerequisiteSpec struct {
	Cmd      string `json:"cmd"`
	Required *bool  `json:"required,omitempty"`
	Purpose  string `json:"purpose,omitempty"`
	// Verify the command is visible on a standard non-login PATH
	CheckNonLoginPath *bool        `json:"checkNonLoginPath,omitempty"`
	InstallHint       *InstallHint `json:"installHint,omitempty"`
}

type PackCompatibility struct {
	Harnesses    []HarnessID     `json:"harnesses,omitzero"`
	TestedModels Ordered[string] `json:"testedModels,omitzero"`
}

type ManifestRule struct {
	ID        string      `json:"id,omitempty"`
	File      string      `json:"file,omitempty"`
	Content   string      `json:"content,omitempty"`
	Harnesses []HarnessID `json:"harnesses,omitzero"`
}

type ManifestGuidance struct {
	RelativePath string `json:"relativePath"`
	Content      string `json:"content"`
}

type PackManifest struct {
	SchemaVersion int                `json:"schemaVersion,omitempty"`
	Name          string             `json:"name"`
	Version       string             `json:"version"`
	Description   string             `json:"description,omitempty"`
	Tags          []string           `json:"tags,omitzero"`
	Compatibility *PackCompatibility `json:"compatibility,omitempty"`
	Rules         []ManifestRule     `json:"rules,omitzero"`
	// Directory under the pack root holding skill folders with SKILL.md
	SkillsDir string `json:"skillsDir,omitempty"`
	// Directory under the pack root holding guidance markdown files
	GuidanceDir   string             `json:"guidanceDir,omitempty"`
	Guidance      []ManifestGuidance `json:"guidance,omitzero"`
	Mcps          []McpSpec          `json:"mcps,omitzero"`
	Guardrails    *GuardrailPolicy   `json:"guardrails,omitempty"`
	Prerequisites []PrerequisiteSpec `json:"prerequisites,omitzero"`
	// Other packs this one brings with it: `builtin:<name>` or a `./` or `../`
	// path to a pack in the same repository. Never a pack from another
	// repository, so following one pack never installs a second source.
	Includes []string `json:"includes,omitzero"`
}

type LoadedPack struct {
	ID       string
	Source   string
	Manifest PackManifest
	RootDir  string
	// Top of the repository checkout this pack was read from (GitHub packs)
	RepoDir string
	Commit  string
	// The pack whose `includes` brought this one in, when it was not asked for directly
	IncludedBy    string
	Rules         []RuleFragment
	Skills        []SkillEntry
	Guidance      []GuidanceEntry
	Mcps          []McpSpec
	Guardrails    *GuardrailPolicy
	Prerequisites []PrerequisiteSpec
}

type ProfileOverride struct {
	Description  string           `json:"description,omitempty"`
	Mode         AgentMode        `json:"mode,omitempty"`
	Packs        []string         `json:"packs,omitzero"`
	ExcludePacks []string         `json:"excludePacks,omitzero"`
	Mcps         []McpSpec        `json:"mcps,omitzero"`
	ExcludeMcps  []string         `json:"excludeMcps,omitzero"`
	Guardrails   *GuardrailPolicy `json:"guardrails,omitempty"`
	// Appended after the base personalRules unless replacePersonalRules is true
	PersonalRules        string      `json:"personalRules,omitempty"`
	ReplacePersonalRules *bool       `json:"replacePersonalRules,omitempty"`
	Harnesses            []HarnessID `json:"harnesses,omitzero"`
}

type RemoteConfig struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch,omitempty"`
}

type UserConfig struct {
	SchemaVersion int       `json:"schemaVersion"`
	Mode          AgentMode `json:"mode"`
	// Ordered pack references: builtin:<name>, gh:<owner/repo>[@ref], local:<path>
	Packs         []string                 `json:"packs"`
	Mcps          []McpSpec                `json:"mcps,omitzero"`
	Guardrails    *GuardrailPolicy         `json:"guardrails,omitempty"`
	PersonalRules string                   `json:"personalRules,omitempty"`
	Harnesses     []HarnessID              `json:"harnesses,omitzero"`
	Profiles      Ordered[ProfileOverride] `json:"profiles,omitzero"`
	// GitHub repo (e.g. "me/my-vibepack") for multi-machine push/pull
	Remote *RemoteConfig `json:"remote,omitempty"`
}

type LockedPack struct {
	Source    string `json:"source"`
	Version   string `json:"version"`
	Commit    string `json:"commit,omitempty"`
	UpdatedAt string `json:"updatedAt"`
}

type LockedMcp struct {
	Transport  string `json:"transport"`
	Package    string `json:"package,omitempty"`
	Version    string `json:"version"`
	ResolvedAt string `json:"resolvedAt"`
}

type Lockfile struct {
	SchemaVersion int                 `json:"schemaVersion"`
	Packs         Ordered[LockedPack] `json:"packs"`
	Mcps          Ordered[LockedMcp]  `json:"mcps"`
}

type HarnessManagedState struct {
	McpNames        []string `json:"mcpNames"`
	PermissionAllow []string `json:"permissionAllow"`
	PermissionAsk   []string `json:"permissionAsk"`
	PermissionDeny  []string `json:"permissionDeny"`
	SkillNames      []string `json:"skillNames"`
}

type ManagedState struct {
	SchemaVersion int    `json:"schemaVersion"`
	LastSyncedAt  string `json:"lastSyncedAt"`
	// Machine-local active profile name (never synced to the remote repo)
	ActiveProfile  string                       `json:"activeProfile,omitempty"`
	Harnesses      Ordered[HarnessManagedState] `json:"harnesses"`
	SharedSkills   []string                     `json:"sharedSkills"`
	SharedGuidance []string                     `json:"sharedGuidance"`
}

type ComposedGuardrails struct {
	Mode           AgentMode
	Allow          []CommandGuardrail
	Ask            []CommandGuardrail
	Deny           []CommandGuardrail
	AllowMcp       []string
	AskMcp         []string
	DenyMcp        []string
	AllowNativeWeb bool
	SandboxNetwork bool
}

func (g ComposedGuardrails) Policy() GuardrailPolicy {
	web, net := g.AllowNativeWeb, g.SandboxNetwork
	return GuardrailPolicy{
		Mode: g.Mode, Allow: g.Allow, Ask: g.Ask, Deny: g.Deny,
		AllowMcp: g.AllowMcp, AskMcp: g.AskMcp, DenyMcp: g.DenyMcp,
		AllowNativeWeb: &web, SandboxNetwork: &net,
	}
}

type ComposedMcp struct {
	McpSpec
	SourcePack string
}

type ComposedVibe struct {
	Mode           AgentMode
	Packs          []LoadedPack
	RulesByHarness map[HarnessID]string
	Skills         []SkillEntry
	Guidance       []GuidanceEntry
	Mcps           []ComposedMcp
	Guardrails     ComposedGuardrails
	Prerequisites  []PrerequisiteSpec
}

func boolPtr(b bool) *bool { return &b }

func isTrue(b *bool) bool { return b != nil && *b }
