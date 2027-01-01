package app

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Fetcher gets a URL and returns the HTTP status and body.
type Fetcher func(url string) (status int, body []byte, err error)

func httpFetch(url string) (int, []byte, error) {
	client := &http.Client{Timeout: 30 * time.Second}
	res, err := client.Get(url)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	return res.StatusCode, body, err
}

// Launcher is how a harness starts one MCP server: a local command ("stdio") or a URL ("http").
type Launcher struct {
	Kind    string
	Command string
	Args    []string
	URL     string
	Env     Ordered[string]
	EnvVars []string
}

type NamedLauncher struct {
	Name     string
	Launcher Launcher
}

var harnessNativeCapabilities = map[HarnessID][]string{
	"agy":    {"web-search"},
	"claude": {"web-fetch", "web-search"},
	"codex":  {"web-search"},
}

func shouldInstallMcpForHarness(mcp McpSpec, harness HarnessID) bool {
	if len(mcp.Harnesses) > 0 && !contains(mcp.Harnesses, harness) {
		return false
	}
	if !isTrue(mcp.ForceAll) && len(mcp.SkipIfNative) > 0 {
		native := harnessNativeCapabilities[harness]
		all := true
		for _, capability := range mcp.SkipIfNative {
			if !contains(native, capability) {
				all = false
				break
			}
		}
		if all {
			return false
		}
	}
	return true
}

var exactVersion = regexp.MustCompile(`^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$`)

func isExactVersion(version string) bool {
	return exactVersion.MatchString(strings.TrimSpace(version))
}

// encodeURIComponent escapes everything except the characters JavaScript's function of the same name leaves alone.
func encodeURIComponent(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', strings.IndexByte("-_.!~*'()", c) >= 0:
			b.WriteByte(c)
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func fetchLatestNpmVersion(pkg string, fetcher Fetcher) (string, error) {
	encoded := encodeURIComponent(pkg)
	if strings.HasPrefix(pkg, "@") {
		encoded = "@" + encodeURIComponent(pkg[1:])
	}
	status, body, err := fetcher("https://registry.npmjs.org/" + encoded + "/latest")
	if err != nil {
		return "", err
	}
	if status < 200 || status > 299 {
		return "", fmt.Errorf("Failed to resolve npm package %s (HTTP %d)", pkg, status)
	}
	var data struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(body, &data); err != nil {
		return "", err
	}
	if data.Version == "" {
		return "", fmt.Errorf("npm registry returned no version for %s", pkg)
	}
	return data.Version, nil
}

func fetchLatestPypiVersion(pkg string, fetcher Fetcher) (string, error) {
	status, body, err := fetcher("https://pypi.org/pypi/" + encodeURIComponent(pkg) + "/json")
	if err != nil {
		return "", err
	}
	if status < 200 || status > 299 {
		return "", fmt.Errorf("Failed to resolve PyPI package %s (HTTP %d)", pkg, status)
	}
	var data struct {
		Info struct {
			Version string `json:"version"`
		} `json:"info"`
	}
	if err := json.Unmarshal(body, &data); err != nil {
		return "", err
	}
	if data.Info.Version == "" {
		return "", fmt.Errorf("PyPI returned no version for %s", pkg)
	}
	return data.Info.Version, nil
}

type McpChange struct {
	Name        string
	PackageName string
	From        string
	To          string
}

type McpResolution struct {
	Pinned       []PinnedMcp
	UpdatedLocks Ordered[LockedMcp]
	Changes      []McpChange
	Warnings     []string
}

type ResolveOptions struct {
	Refresh bool
	Offline bool
	Fetcher Fetcher
}

// resolveMcps pins each packaged MCP server to an exact version: the one the
// spec names, else the locked one, else the registry's latest.
func resolveMcps(specs []ComposedMcp, existingLock Lockfile, opts ResolveOptions) (McpResolution, error) {
	fetcher := opts.Fetcher
	if fetcher == nil {
		fetcher = httpFetch
	}
	res := McpResolution{Pinned: []PinnedMcp{}, UpdatedLocks: existingLock.Mcps.Clone(), Changes: []McpChange{}, Warnings: []string{}}

	for _, spec := range specs {
		sourcePack := spec.SourcePack
		if sourcePack == "" {
			sourcePack = "user"
		}
		if spec.Transport == "command" || spec.Transport == "http" {
			res.Pinned = append(res.Pinned, PinnedMcp{McpSpec: spec.McpSpec, SourcePack: sourcePack})
			continue
		}

		pkg := spec.Package
		if pkg == "" {
			return res, fmt.Errorf(`MCP "%s" with transport "%s" must specify "package".`, spec.Name, spec.Transport)
		}

		locked, hasLock := existingLock.Mcps.Get(spec.Name)
		lockMatches := hasLock && locked.Package == pkg
		resolved := ""

		switch {
		case spec.Version != "" && isExactVersion(spec.Version):
			resolved = strings.TrimSpace(spec.Version)
		case !opts.Refresh && lockMatches && locked.Transport == spec.Transport:
			resolved = locked.Version
		case !opts.Offline:
			var latest string
			var err error
			if spec.Transport == "npm" {
				latest, err = fetchLatestNpmVersion(pkg, fetcher)
			} else {
				latest, err = fetchLatestPypiVersion(pkg, fetcher)
			}
			switch {
			case err == nil:
				resolved = latest
			case lockMatches:
				resolved = locked.Version
				res.Warnings = append(res.Warnings, fmt.Sprintf(`Could not reach registry for MCP "%s" (%s); keeping locked version %s.`, spec.Name, pkg, locked.Version))
			default:
				res.Warnings = append(res.Warnings, fmt.Sprintf(`Could not resolve version for MCP "%s" (%s): %s. Using unpinned launcher.`, spec.Name, pkg, err.Error()))
			}
		case lockMatches:
			resolved = locked.Version
		default:
			res.Warnings = append(res.Warnings, fmt.Sprintf(`Offline mode and no lock entry for MCP "%s" (%s); using unpinned launcher.`, spec.Name, pkg))
		}

		if resolved != "" {
			if locked.Version != resolved {
				res.Changes = append(res.Changes, McpChange{Name: spec.Name, PackageName: pkg, From: locked.Version, To: resolved})
			}
			res.UpdatedLocks.Set(spec.Name, LockedMcp{Transport: spec.Transport, Package: pkg, Version: resolved, ResolvedAt: isoNow()})
		}
		res.Pinned = append(res.Pinned, PinnedMcp{McpSpec: spec.McpSpec, ResolvedVersion: resolved, SourcePack: sourcePack})
	}
	return res, nil
}

func compileMcpLauncher(mcp PinnedMcp) (Launcher, error) {
	args := mcp.Args
	if args == nil {
		args = []string{}
	}
	switch mcp.Transport {
	case "http":
		if mcp.URL == "" {
			return Launcher{}, fmt.Errorf(`HTTP MCP "%s" is missing "url".`, mcp.Name)
		}
		return Launcher{Kind: "http", URL: mcp.URL, Env: mcp.Env, EnvVars: mcp.EnvVars}, nil
	case "command":
		if mcp.Command == "" {
			return Launcher{}, fmt.Errorf(`Command MCP "%s" is missing "command".`, mcp.Name)
		}
		return Launcher{Kind: "stdio", Command: mcp.Command, Args: args, Env: mcp.Env, EnvVars: mcp.EnvVars}, nil
	case "npm":
		pkgSpec := mcp.Package
		if mcp.ResolvedVersion != "" {
			pkgSpec = mcp.Package + "@" + mcp.ResolvedVersion
		}
		return Launcher{Kind: "stdio", Command: "npx", Args: append([]string{"-y", pkgSpec}, args...), Env: mcp.Env, EnvVars: mcp.EnvVars}, nil
	}
	// pypi runs through uvx
	pkgSpec := mcp.Package
	if mcp.ResolvedVersion != "" {
		pkgSpec = mcp.Package + "==" + mcp.ResolvedVersion
	}
	full := append([]string{pkgSpec}, args...)
	if mcp.Command != "" {
		full = append([]string{"--from", pkgSpec, mcp.Command}, args...)
	}
	return Launcher{Kind: "stdio", Command: "uvx", Args: full, Env: mcp.Env, EnvVars: mcp.EnvVars}, nil
}
