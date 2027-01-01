package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func seedHarnesses(t *testing.T) Paths {
	t.Helper()
	paths := ResolvePaths(tempDir(t))
	for _, dir := range []string{filepath.Dir(paths.Agy.CliSettings), paths.Claude.RootDir, paths.Codex.RootDir} {
		must(t, os.MkdirAll(dir, 0o755))
	}
	return paths
}

func TestProfileNames(t *testing.T) {
	for _, name := range []string{"mac", "spark", "dev-box_1.2"} {
		equal(t, isValidProfileName(name), true, name)
	}
	for _, name := range []string{"", "default", "DEFAULT", "../escape", "mac/dev", "has space"} {
		equal(t, isValidProfileName(name), false, name)
	}
	_, err := assertValidProfileName("default")
	wantErr(t, err, "(?i)reserved")
}

func mcpKinds(mcps []McpSpec) []string {
	out := []string{}
	for _, m := range mcps {
		out = append(out, m.Name+":"+m.Transport)
	}
	return out
}

func TestProfileMergesPacksMcpsExclusionsAndPersonalRules(t *testing.T) {
	var base UserConfig
	must(t, json.Unmarshal([]byte(`{
		"schemaVersion": 1,
		"mode": "auto",
		"packs": ["builtin:safe-git-github", "builtin:web-and-bugs"],
		"mcps": [
			{ "name": "shared-mcp", "transport": "http", "url": "https://example.com/mcp" },
			{ "name": "hypervibe", "transport": "npm", "package": "@hypervibe/hypervibe", "version": "latest" }
		],
		"personalRules": "Shared base rule.",
		"profiles": {
			"mac": {
				"packs": ["builtin:code-search-verify"],
				"mcps": [{ "name": "hypervibe", "transport": "command", "command": "node", "args": ["/local/hv/mcp.js"] }],
				"personalRules": "Mac dev rule."
			},
			"spark": {
				"excludePacks": ["builtin:safe-git-github"],
				"excludeMcps": ["shared-mcp", "fetch"],
				"replacePersonalRules": true,
				"personalRules": "Spark user-like rule."
			}
		}
	}`), &base))

	mac := v(resolveEffectiveConfig(&base, "mac"))
	equal(t, mac.Config.Packs, []string{"builtin:safe-git-github", "builtin:web-and-bugs", "builtin:code-search-verify"})
	equal(t, mcpKinds(mac.Config.Mcps), []string{"shared-mcp:http", "hypervibe:command"})
	equal(t, mac.Config.PersonalRules, "Shared base rule.\n\nMac dev rule.")

	spark := v(resolveEffectiveConfig(&base, "spark"))
	equal(t, spark.Config.Packs, []string{"builtin:web-and-bugs"})
	equal(t, mcpKinds(spark.Config.Mcps), []string{"hypervibe:npm"})
	equal(t, spark.ExcludeMcps["fetch"], true)
	equal(t, spark.Config.PersonalRules, "Spark user-like rule.")

	_, err := resolveEffectiveConfig(&base, "missing")
	wantErr(t, err, "Available profiles: mac, spark")
}

func TestProfilesAcrossTwoMachinesWithPushAndPull(t *testing.T) {
	bareRemote := tempDir(t)

	// A bare git repo with a first commit, so push and pull work offline
	git(t, bareRemote, "init", "--quiet", "--bare")
	seedClone := tempDir(t)
	git(t, seedClone, "clone", "--quiet", bareRemote, ".")
	write(t, filepath.Join(seedClone, "README.md"), "# sync repo\n")
	git(t, seedClone, "add", "README.md")
	git(t, seedClone, "commit", "--quiet", "-m", "init")
	git(t, seedClone, "push", "--quiet", "-u", "origin", "HEAD")
	// The cached clones that push and pull make commit as this user.
	t.Setenv("GIT_AUTHOR_NAME", "Test User")
	t.Setenv("GIT_AUTHOR_EMAIL", "test@example.com")
	t.Setenv("GIT_COMMITTER_NAME", "Test User")
	t.Setenv("GIT_COMMITTER_EMAIL", "test@example.com")

	macPaths, sparkPaths := seedHarnesses(t), seedHarnesses(t)
	fetcher := mockFetcher(map[string]string{"mcp-server-fetch": "2026.12.5", "@hypervibe/hypervibe": "0.1.53"})
	with := ManageOptions{Fetcher: fetcher, Which: fakeWhich}
	inProfile := func(profile string) ManageOptions {
		return ManageOptions{Profile: profile, Fetcher: fetcher, Which: fakeWhich}
	}
	activeProfile := func(paths Paths) string { return v(loadState(paths)).ActiveProfile }

	base := createDefaultConfig([]string{"builtin:safe-git-github", "builtin:web-and-bugs"})
	base.PersonalRules = "Always keep answers concise."
	must(t, saveUserConfig(macPaths, &base))

	// Create and activate "mac"
	v(runProfileCreate(macPaths, "mac", ProfileCreateOptions{ManageOptions: with, Description: "Dev Mac", Use: true}))
	equal(t, activeProfile(macPaths), "mac")

	// A local Hypervibe MCP in "mac" updates the Mac's harnesses immediately
	localHypervibe := McpSpec{Name: "hypervibe", Transport: "command", Command: "node", Args: []string{"/Users/dave/projects/hypervibe/dist/mcp.js"}}
	v(runAddMcp(macPaths, localHypervibe, inProfile("mac")))
	equal(t, CompactJSON(jget(t, macPaths.Agy.McpConfig, "mcpServers", "hypervibe")), `{"command":"node","args":["/Users/dave/projects/hypervibe/dist/mcp.js"]}`)
	equal(t, CompactJSON(jget(t, macPaths.Agy.McpConfig, "mcpServers", "fetch", "args")), `["mcp-server-fetch==2026.12.5"]`)

	// Create "spark" and give it the published @hypervibe/hypervibe MCP, from the Mac
	v(runProfileCreate(macPaths, "spark", ProfileCreateOptions{Description: "Spark user-like machine"}))
	publishedHypervibe := McpSpec{Name: "hypervibe", Transport: "npm", Package: "@hypervibe/hypervibe", Version: "latest"}
	sparkMcpOut := v(runAddMcp(macPaths, publishedHypervibe, inProfile("spark")))
	hasText(t, sparkMcpOut, "Pinned @hypervibe/hypervibe @ 0.1.53", `Active profile is "mac"`)

	// The Mac's harnesses still point at local Hypervibe, and the lockfile carries the spark pin
	equal(t, jget(t, macPaths.Agy.McpConfig, "mcpServers", "hypervibe", "command"), any("node"))
	lockedHypervibe := func() string {
		lock := v(loadLockfile(macPaths))
		locked, _ := lock.Mcps.Get("hypervibe")
		return locked.Version
	}
	equal(t, lockedHypervibe(), "0.1.53")

	// Previewing spark from the Mac changes neither its active profile nor its files
	drySpark := v(runSync(macPaths, SyncOptions{Profile: ProfileRequest{Set: true, Name: "spark"}, DryRun: true, Fetcher: fetcher, Which: fakeWhich}))
	equal(t, drySpark.ActiveProfile, "spark")
	pinnedVersion := ""
	for _, m := range drySpark.PinnedMcps {
		if m.Name == "hypervibe" {
			pinnedVersion = m.ResolvedVersion
		}
	}
	equal(t, pinnedVersion, "0.1.53")
	equal(t, activeProfile(macPaths), "mac")

	// Re-syncing the Mac keeps spark's lockfile entries
	v(runSync(macPaths, SyncOptions{Fetcher: fetcher, Which: fakeWhich}))
	equal(t, lockedHypervibe(), "0.1.53")

	// Exclude a shared pack and add a profile-specific one on spark
	v(runRemovePack(macPaths, "builtin:safe-git-github", ManageOptions{Profile: "spark"}))
	v(runAddPack(macPaths, "builtin:code-search-verify", ManageOptions{Profile: "spark"}))
	hasText(t, v(runProfileList(macPaths)), "* mac (active)")
	sparkList := v(runList(macPaths, ProfileRequest{Set: true, Name: "spark"}))
	hasText(t, sparkList, "builtin:code-search-verify")
	noText(t, sparkList, "builtin:safe-git-github")

	// Push config (both profiles) and lockfile from the Mac
	hasText(t, v(runPush(macPaths, "dave/my-vibepack", bareRemote)), "profiles: mac, spark")
	equal(t, pathExists(filepath.Join(macPaths.CacheDir, "remote", "dave__my-vibepack", "state.json")), false)

	// On the Spark: pulling with an unknown profile fails without saving config
	pull := func(repo, profile string) (string, error) {
		return runPull(sparkPaths, repo, PullOptions{Profile: ProfileRequest{Set: profile != "", Name: profile}, CloneURLOverride: bareRemote, Fetcher: fetcher, Which: fakeWhich})
	}
	_, err := pull("dave/my-vibepack", "nonexistent")
	wantErr(t, err, "Available profiles: mac, spark")
	if v(loadUserConfig(sparkPaths)) != nil {
		t.Fatal("a failed pull saved config")
	}

	hasText(t, v(pull("dave/my-vibepack", "spark")), "[profile: spark]")
	equal(t, activeProfile(sparkPaths), "spark")

	// The Spark gets pinned @hypervibe/hypervibe@0.1.53 in all three agents
	pinned := `["-y","@hypervibe/hypervibe@0.1.53"]`
	equal(t, CompactJSON(jget(t, sparkPaths.Agy.McpConfig, "mcpServers", "hypervibe")), `{"command":"npx","args":`+pinned+`}`)
	equal(t, CompactJSON(jget(t, sparkPaths.Claude.UserConfigJSON, "mcpServers", "hypervibe", "args")), pinned)
	equal(t, *parseCodexMcpServer(read(t, sparkPaths.Codex.ConfigToml), "hypervibe"), CodexMcpServer{Command: "npx", Args: []string{"-y", "@hypervibe/hypervibe@0.1.53"}})

	doctorMessages(t, macPaths)
	doctorMessages(t, sparkPaths)

	// A shared change pushed from the Mac and pulled on the Spark without --profile keeps the Spark on "spark"
	updated := v(loadUserConfig(macPaths))
	updated.PersonalRules = "Updated shared rule for every machine."
	must(t, saveUserConfig(macPaths, updated))
	v(runPush(macPaths, "dave/my-vibepack", bareRemote))
	v(pull("", ""))
	equal(t, activeProfile(sparkPaths), "spark")
	for _, file := range []string{sparkPaths.Codex.AgentsMd, sparkPaths.Agy.AgentsMd, sparkPaths.Claude.ClaudeMd} {
		hasText(t, read(t, file), "Updated shared rule for every machine.")
	}
	// The Spark excluded safe-git-github and added code-search-verify
	hasText(t, read(t, sparkPaths.Codex.ManagedRulesFile), `pattern=["find", "-delete"]`)
	noText(t, read(t, sparkPaths.Codex.ManagedRulesFile), `pattern=["git", "push"`)
	equal(t, jget(t, sparkPaths.Agy.McpConfig, "mcpServers", "hypervibe", "command"), any("npx"))

	// Removing an MCP in a profile excludes the pack's MCP; leaving the profile brings it back
	v(runRemoveMcp(sparkPaths, "fetch", ManageOptions{Profile: "spark"}))
	equal(t, jget(t, sparkPaths.Agy.McpConfig, "mcpServers", "fetch"), nil)

	v(runProfileUse(sparkPaths, "default", with))
	equal(t, activeProfile(sparkPaths), "")
	if jget(t, sparkPaths.Agy.McpConfig, "mcpServers", "fetch") == nil {
		t.Fatal("fetch did not come back on the shared base")
	}

	v(runProfileUse(sparkPaths, "mac", with))
	v(runProfileRemove(sparkPaths, "mac", with))
	equal(t, activeProfile(sparkPaths), "")
	if _, exists := v(loadUserConfig(sparkPaths)).Profiles.Get("mac"); exists {
		t.Fatal("profile mac was not removed")
	}
}
