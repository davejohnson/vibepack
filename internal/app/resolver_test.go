package app

import (
	"fmt"
	neturl "net/url"
	"strings"
	"testing"
)

func mockFetcher(versions map[string]string) Fetcher {
	return func(url string) (int, []byte, error) {
		for key, version := range versions {
			decoded, _ := neturl.PathUnescape(url)
			if strings.Contains(url, encodeURIComponent(key)) || strings.Contains(url, key) || strings.Contains(decoded, key) {
				if strings.Contains(url, "npmjs.org") {
					return 200, []byte(fmt.Sprintf(`{"version":%q}`, version)), nil
				}
				return 200, []byte(fmt.Sprintf(`{"info":{"version":%q}}`, version)), nil
			}
		}
		return 404, []byte("{}"), nil
	}
}

func TestMcpVersionsArePinnedUntilRefresh(t *testing.T) {
	specs := []ComposedMcp{
		{McpSpec: McpSpec{Name: "fetch", Transport: "pypi", Package: "mcp-server-fetch", Version: "latest", SkipIfNative: []string{"web-fetch"}}},
		{McpSpec: McpSpec{Name: "context7", Transport: "npm", Package: "@upstash/context7-mcp", Version: "latest"}},
	}
	first := v(resolveMcps(specs, createEmptyLockfile(), ResolveOptions{
		Fetcher: mockFetcher(map[string]string{"mcp-server-fetch": "0.6.2", "context7-mcp": "1.4.0"}),
	}))
	equal(t, first.Pinned[0].ResolvedVersion, "0.6.2")
	equal(t, first.Pinned[1].ResolvedVersion, "1.4.0")
	equal(t, len(first.Changes), 2)

	locked := createEmptyLockfile()
	locked.Mcps = first.UpdatedLocks
	newer := mockFetcher(map[string]string{"mcp-server-fetch": "0.7.0", "context7-mcp": "1.5.0"})

	// Without refresh, locked versions stay pinned even if upstream has newer versions
	second := v(resolveMcps(specs, locked, ResolveOptions{Fetcher: newer}))
	equal(t, second.Pinned[0].ResolvedVersion, "0.6.2")
	equal(t, second.Pinned[1].ResolvedVersion, "1.4.0")
	equal(t, len(second.Changes), 0)

	// With refresh (vibepack update), versions bump together
	updated := v(resolveMcps(specs, locked, ResolveOptions{Refresh: true, Fetcher: newer}))
	equal(t, updated.Pinned[0].ResolvedVersion, "0.7.0")
	equal(t, updated.Pinned[1].ResolvedVersion, "1.5.0")
	equal(t, updated.Changes, []McpChange{
		{Name: "fetch", PackageName: "mcp-server-fetch", From: "0.6.2", To: "0.7.0"},
		{Name: "context7", PackageName: "@upstash/context7-mcp", From: "1.4.0", To: "1.5.0"},
	})
}

func TestMcpLaunchers(t *testing.T) {
	uvx := v(compileMcpLauncher(PinnedMcp{
		McpSpec: McpSpec{Name: "fetch", Transport: "pypi", Package: "mcp-server-fetch"}, ResolvedVersion: "0.6.2", SourcePack: "builtin:web-and-bugs",
	}))
	equal(t, uvx, Launcher{Kind: "stdio", Command: "uvx", Args: []string{"mcp-server-fetch==0.6.2"}})

	npx := v(compileMcpLauncher(PinnedMcp{
		McpSpec: McpSpec{Name: "context7", Transport: "npm", Package: "@upstash/context7-mcp"}, ResolvedVersion: "1.4.0", SourcePack: "user",
	}))
	equal(t, npx, Launcher{Kind: "stdio", Command: "npx", Args: []string{"-y", "@upstash/context7-mcp@1.4.0"}})
}

func TestNativeCapabilitySkip(t *testing.T) {
	fetch := McpSpec{Name: "fetch", Transport: "pypi", Package: "mcp-server-fetch", SkipIfNative: []string{"web-fetch"}}
	equal(t, shouldInstallMcpForHarness(fetch, "agy"), true)
	equal(t, shouldInstallMcpForHarness(fetch, "codex"), true)
	equal(t, shouldInstallMcpForHarness(fetch, "claude"), false)
	fetch.ForceAll = boolPtr(true)
	equal(t, shouldInstallMcpForHarness(fetch, "claude"), true)
}
