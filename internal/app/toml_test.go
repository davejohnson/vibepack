package app

import (
	"strings"
	"testing"
)

const sampleCodexToml = `model = "gpt-5.4"

[mcp_servers.hypervibe-local]
command = "/usr/local/bin/node"
args = ["/Users/dave/projects/hypervibe/dist/mcp.js"]

[mcp_servers.hypervibe-local.tools.deploy]
approval_mode = "approve"

[mcp_servers.fetch]
command = "uvx"
args = ["mcp-server-fetch"]

[mcp_servers.openaiDeveloperDocs]
url = "https://developers.openai.com/mcp"
`

func TestCodexTomlUpsertKeepsUnmanagedServers(t *testing.T) {
	res := upsertCodexConfigToml(sampleCodexToml, []NamedLauncher{
		{"fetch", Launcher{Kind: "stdio", Command: "uvx", Args: []string{"mcp-server-fetch==0.6.2"}}},
		{"context7", Launcher{Kind: "stdio", Command: "npx", Args: []string{"-y", "@upstash/context7-mcp@1.4.0"}}},
	}, []string{"fetch"})

	equal(t, res.Updated, []string{"fetch"})
	equal(t, res.Added, []string{"context7"})
	equal(t, len(res.Removed), 0)
	hasText(t, res.Content, `model = "gpt-5.4"`, "[mcp_servers.hypervibe-local]", "[mcp_servers.hypervibe-local.tools.deploy]", "[mcp_servers.openaiDeveloperDocs]")
	equal(t, *parseCodexMcpServer(res.Content, "fetch"), CodexMcpServer{Command: "uvx", Args: []string{"mcp-server-fetch==0.6.2"}})
	equal(t, *parseCodexMcpServer(res.Content, "context7"), CodexMcpServer{Command: "npx", Args: []string{"-y", "@upstash/context7-mcp@1.4.0"}})
}

func TestCodexTomlUpsertRemovesPrunedServers(t *testing.T) {
	res := upsertCodexConfigToml(sampleCodexToml, nil, []string{"fetch"})
	equal(t, res.Removed, []string{"fetch"})
	if parseCodexMcpServer(res.Content, "fetch") != nil {
		t.Fatal("fetch was not removed")
	}
	hasText(t, res.Content, "[mcp_servers.hypervibe-local]", "[mcp_servers.openaiDeveloperDocs]")
}

func TestTopLevelTomlStringIsAddedBeforeTheFirstSection(t *testing.T) {
	content, added := addTopLevelTomlString(sampleCodexToml, "approvals_reviewer", "auto_review")
	equal(t, added, true)
	if !strings.HasPrefix(content, "model = \"gpt-5.4\"\napprovals_reviewer = \"auto_review\"\n\n[mcp_servers.hypervibe-local]") {
		t.Fatalf("key not placed after the top-level keys:\n%s", content)
	}
	value, ok := readTopLevelTomlString(content, "approvals_reviewer")
	equal(t, []any{value, ok}, []any{"auto_review", true})
	if !strings.HasSuffix(content, sampleCodexToml[strings.Index(sampleCodexToml, "[mcp_servers.hypervibe-local]"):]) {
		t.Fatal("content after the insertion changed")
	}
}

func TestTopLevelTomlStringLeavesAnExistingValueAlone(t *testing.T) {
	custom := "approvals_reviewer = \"user\" # my choice\nmodel = \"gpt-5.4\"\n"
	content, added := addTopLevelTomlString(custom, "approvals_reviewer", "auto_review")
	equal(t, []any{content, added}, []any{custom, false})
	value, _ := readTopLevelTomlString(custom, "approvals_reviewer")
	equal(t, value, "user")
}

func TestTopLevelTomlStringInEmptyAndSectionFirstFiles(t *testing.T) {
	content, _ := addTopLevelTomlString("", "approvals_reviewer", "auto_review")
	equal(t, content, "approvals_reviewer = \"auto_review\"\n")
	content, _ = addTopLevelTomlString("[tui]\ntheme = \"dark\"\n", "approvals_reviewer", "auto_review")
	equal(t, content, "approvals_reviewer = \"auto_review\"\n\n[tui]\ntheme = \"dark\"\n")
}

func TestTopLevelTomlKeyIsNotConfusedWithSectionsOrArrays(t *testing.T) {
	inSection := "model = \"x\"\n\n[profiles.work]\napprovals_reviewer = \"user\"\n"
	equal(t, hasTopLevelTomlKey(inSection, "approvals_reviewer"), false)
	_, ok := readTopLevelTomlString(inSection, "approvals_reviewer")
	equal(t, ok, false)

	multiLine := "notify = [\n  \"a\",\n  [\"nested\"],\n]\nmodel = \"x\"\n\n[tui]\n"
	content, _ := addTopLevelTomlString(multiLine, "approvals_reviewer", "auto_review")
	equal(t, content, "notify = [\n  \"a\",\n  [\"nested\"],\n]\nmodel = \"x\"\napprovals_reviewer = \"auto_review\"\n\n[tui]\n")
}

func TestTopLevelTomlKeyWhenFirstSectionNamesAFolder(t *testing.T) {
	trusted := "model = \"m\"\n\n[projects.\"/Users/me/projects/app\"]\ntrust_level = \"trusted\"\n\n[notice]\nseen = true\n"
	content, _ := addTopLevelTomlString(trusted, "sandbox_mode", "workspace-write")
	equal(t, content, "model = \"m\"\nsandbox_mode = \"workspace-write\"\n\n[projects.\"/Users/me/projects/app\"]\ntrust_level = \"trusted\"\n\n[notice]\nseen = true\n")

	misplaced := "model = \"m\"\n\n[projects.\"/Users/me/projects/app\"]\nsandbox_mode = \"workspace-write\"\n"
	_, ok := readTopLevelTomlString(misplaced, "sandbox_mode")
	equal(t, ok, false)
	equal(t, hasTopLevelTomlKey(misplaced, "sandbox_mode"), false)
}

func TestTomlTableBooleans(t *testing.T) {
	content, added := addTomlTableBoolean("model = \"x\"\n\n[tui]\ntheme = \"dark\"\n", "sandbox_workspace_write", "network_access", true)
	equal(t, added, true)
	equal(t, content, "model = \"x\"\n\n[tui]\ntheme = \"dark\"\n\n[sandbox_workspace_write]\nnetwork_access = true\n")
	value, ok := readTomlTableBoolean(content, "sandbox_workspace_write", "network_access")
	equal(t, []bool{value, ok}, []bool{true, true})

	existing := "[sandbox_workspace_write]\nwritable_roots = [\"/data\"]\n\n[tui]\ntheme = \"dark\"\n"
	content, _ = addTomlTableBoolean(existing, "sandbox_workspace_write", "network_access", true)
	equal(t, content, "[sandbox_workspace_write]\nwritable_roots = [\"/data\"]\nnetwork_access = true\n\n[tui]\ntheme = \"dark\"\n")

	off := "[sandbox_workspace_write]\nnetwork_access = false # my choice\n"
	content, added = addTomlTableBoolean(off, "sandbox_workspace_write", "network_access", true)
	equal(t, []any{content, added}, []any{off, false})
	value, ok = readTomlTableBoolean(off, "sandbox_workspace_write", "network_access")
	equal(t, []bool{value, ok}, []bool{false, true})
	_, ok = readTomlTableBoolean("[other]\nnetwork_access = true\n", "sandbox_workspace_write", "network_access")
	equal(t, ok, false)
}
