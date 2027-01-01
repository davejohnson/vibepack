package app

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var bareTomlKey = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

func tomlQuote(value string) string { return jsQuote(value) }

func tomlKey(key string) string {
	if bareTomlKey.MatchString(key) {
		return key
	}
	return tomlQuote(key)
}

// parseSectionHeader returns the name inside `[name]`, and false for any other line.
func parseSectionHeader(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "[") || strings.HasPrefix(trimmed, "[[") {
		return "", false
	}
	closeIdx := strings.Index(trimmed, "]")
	if closeIdx == -1 {
		return "", false
	}
	return strings.TrimSpace(trimmed[1:closeIdx]), true
}

func matchesMcpSection(sectionName, mcpName string) bool {
	bare := "mcp_servers." + mcpName
	quoted := "mcp_servers." + tomlQuote(mcpName)
	return sectionName == bare || sectionName == quoted ||
		strings.HasPrefix(sectionName, bare+".") || strings.HasPrefix(sectionName, quoted+".")
}

func quoteAll(items []string) string {
	quoted := make([]string, len(items))
	for i, item := range items {
		quoted[i] = tomlQuote(item)
	}
	return strings.Join(quoted, ", ")
}

func renderCodexMcpBlock(name string, launcher Launcher) string {
	lines := []string{"[mcp_servers." + tomlKey(name) + "]"}
	if launcher.Kind == "http" {
		lines = append(lines, "url = "+tomlQuote(launcher.URL))
	} else {
		lines = append(lines, "command = "+tomlQuote(launcher.Command))
		lines = append(lines, "args = ["+quoteAll(launcher.Args)+"]")
	}
	if len(launcher.EnvVars) > 0 {
		lines = append(lines, "env_vars = ["+quoteAll(launcher.EnvVars)+"]")
	}
	if launcher.Env.Len() > 0 {
		lines = append(lines, "", "[mcp_servers."+tomlKey(name)+".env]")
		for _, k := range launcher.Env.Keys() {
			v, _ := launcher.Env.Get(k)
			lines = append(lines, tomlKey(k)+" = "+tomlQuote(v))
		}
	}
	return strings.Join(lines, "\n")
}

type tomlSection struct {
	header    string
	hasHeader bool
	lines     []string
}

func splitSections(tomlText string) []*tomlSection {
	lines := strings.Split(strings.ReplaceAll(tomlText, "\r\n", "\n"), "\n")
	sections := []*tomlSection{{}}
	for _, line := range lines {
		if header, ok := parseSectionHeader(line); ok {
			sections = append(sections, &tomlSection{header: header, hasHeader: true, lines: []string{line}})
		} else {
			last := sections[len(sections)-1]
			last.lines = append(last.lines, line)
		}
	}
	return sections
}

func trimTrailingBlankLines(lines []string) []string {
	end := len(lines)
	for end > 0 && strings.TrimSpace(lines[end-1]) == "" {
		end--
	}
	return lines[:end]
}

type TomlUpsertResult struct {
	Content string
	Added   []string
	Updated []string
	Removed []string
}

// upsertCodexConfigToml rewrites the managed [mcp_servers.<name>] sections of
// Codex's config.toml and removes pruned ones, leaving comments and unmanaged
// sections as they were.
func upsertCodexConfigToml(existingToml string, desired []NamedLauncher, removeNames []string) TomlUpsertResult {
	sections := splitSections(existingToml)
	desiredByName := map[string]Launcher{}
	desiredNames := []string{}
	for _, d := range desired {
		desiredByName[d.Name] = d.Launcher
		desiredNames = append(desiredNames, d.Name)
	}
	toRemove := []string{}
	for _, n := range dedupe(removeNames) {
		if _, wanted := desiredByName[n]; !wanted {
			toRemove = append(toRemove, n)
		}
	}

	res := TomlUpsertResult{Added: []string{}, Updated: []string{}, Removed: []string{}}

	existingBlocks := map[string]string{}
	for _, name := range desiredNames {
		blocks := []string{}
		for _, s := range sections {
			if s.hasHeader && matchesMcpSection(s.header, name) {
				blocks = append(blocks, strings.Join(trimTrailingBlankLines(s.lines), "\n"))
			}
		}
		if len(blocks) > 0 {
			existingBlocks[name] = strings.Join(blocks, "\n\n")
		}
	}

	kept := []*tomlSection{}
	inserted := map[string]bool{}

	for _, section := range sections {
		if !section.hasHeader {
			kept = append(kept, section)
			continue
		}

		matchedRemove := ""
		for _, rem := range toRemove {
			if matchesMcpSection(section.header, rem) {
				matchedRemove = rem
				break
			}
		}
		if matchedRemove != "" {
			if !contains(res.Removed, matchedRemove) {
				res.Removed = append(res.Removed, matchedRemove)
			}
			continue
		}

		matchedDesired := ""
		for _, name := range desiredNames {
			if matchesMcpSection(section.header, name) {
				matchedDesired = name
				break
			}
		}
		if matchedDesired == "" {
			kept = append(kept, section)
			continue
		}

		// Keep the server's .tools.* tables: they hold the user's own tool approvals.
		bareTools := "mcp_servers." + matchedDesired + ".tools."
		quotedTools := "mcp_servers." + tomlQuote(matchedDesired) + ".tools."
		if strings.HasPrefix(section.header, bareTools) || strings.HasPrefix(section.header, quotedTools) {
			kept = append(kept, section)
			continue
		}

		if !inserted[matchedDesired] {
			rendered := renderCodexMcpBlock(matchedDesired, desiredByName[matchedDesired])
			if existingBlocks[matchedDesired] != rendered {
				res.Updated = append(res.Updated, matchedDesired)
			}
			kept = append(kept, &tomlSection{hasHeader: true, lines: strings.Split(rendered, "\n")})
			inserted[matchedDesired] = true
		}
	}

	for _, name := range desiredNames {
		if !inserted[name] {
			rendered := renderCodexMcpBlock(name, desiredByName[name])
			kept = append(kept, &tomlSection{hasHeader: true, lines: strings.Split(rendered, "\n")})
			res.Added = append(res.Added, name)
		}
	}

	parts := []string{}
	for _, sec := range kept {
		cleaned := trimTrailingBlankLines(sec.lines)
		if len(cleaned) == 0 {
			continue
		}
		parts = append(parts, strings.Join(cleaned, "\n"))
	}
	if len(parts) > 0 {
		res.Content = strings.Join(parts, "\n\n") + "\n"
	}
	return res
}

type CodexMcpServer struct {
	Command string
	Args    []string
	URL     string
}

var (
	tomlCommandLine = regexp.MustCompile(`^command\s*=\s*"((?:[^"\\]|\\.)*)"$`)
	tomlURLLine     = regexp.MustCompile(`^url\s*=\s*"((?:[^"\\]|\\.)*)"$`)
	tomlArgsLine    = regexp.MustCompile(`^args\s*=\s*(\[.*\])$`)
)

// parseCodexMcpServer reads one [mcp_servers.<name>] section, or nil when it is absent.
func parseCodexMcpServer(tomlText, name string) *CodexMcpServer {
	bare := "mcp_servers." + name
	quoted := "mcp_servers." + tomlQuote(name)
	for _, section := range splitSections(tomlText) {
		if !section.hasHeader || (section.header != bare && section.header != quoted) {
			continue
		}
		server := &CodexMcpServer{}
		for _, line := range section.lines[1:] {
			trimmed := strings.TrimSpace(line)
			if m := tomlCommandLine.FindStringSubmatch(trimmed); m != nil {
				_ = json.Unmarshal([]byte(`"`+m[1]+`"`), &server.Command)
				continue
			}
			if m := tomlURLLine.FindStringSubmatch(trimmed); m != nil {
				_ = json.Unmarshal([]byte(`"`+m[1]+`"`), &server.URL)
				continue
			}
			if m := tomlArgsLine.FindStringSubmatch(trimmed); m != nil {
				var args []string
				// A TOML array that is not also JSON is left unread.
				if json.Unmarshal([]byte(m[1]), &args) == nil {
					server.Args = args
				}
			}
		}
		return server
	}
	return nil
}

// A quoted name can hold anything, such as the folder path in [projects."/Users/me/app"].
const headerName = `(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')`

var sectionHeader = regexp.MustCompile(`^\s*\[\[?\s*` + headerName + `(?:\s*\.\s*` + headerName + `)*\s*\]\]?\s*(#.*)?$`)

// firstSectionIndex is the index of the first `[section]` header line, or len(lines) when there is none.
func firstSectionIndex(lines []string) int {
	for i, line := range lines {
		// A real header such as [tui] or [[plugins]]; not a line of a multi-line array value.
		if sectionHeader.MatchString(line) {
			return i
		}
	}
	return len(lines)
}

func topLevelKeyPattern(key string) *regexp.Regexp {
	return regexp.MustCompile(`^\s*` + regexp.QuoteMeta(key) + `\s*=\s*(.*)$`)
}

var trailingTomlComment = regexp.MustCompile(`\s+#.*$`)

func tomlValue(raw string) string {
	return strings.TrimSpace(trailingTomlComment.ReplaceAllString(raw, ""))
}

// readTopLevelTomlString reads a string set before any section. ok is false
// when the key is absent or its value is not a plain string.
func readTopLevelTomlString(tomlText, key string) (value string, ok bool) {
	lines := strings.Split(tomlText, "\n")
	pattern := topLevelKeyPattern(key)
	for _, line := range lines[:firstSectionIndex(lines)] {
		m := pattern.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		var parsed any
		if json.Unmarshal([]byte(tomlValue(m[1])), &parsed) != nil {
			return "", false
		}
		s, isString := parsed.(string)
		return s, isString
	}
	return "", false
}

// hasTopLevelTomlKey is true when the key appears at the top level, whatever its value.
func hasTopLevelTomlKey(tomlText, key string) bool {
	lines := strings.Split(tomlText, "\n")
	pattern := topLevelKeyPattern(key)
	for _, line := range lines[:firstSectionIndex(lines)] {
		if pattern.MatchString(line) {
			return true
		}
	}
	return false
}

// addTopLevelTomlString adds `key = "value"` to the top level when the key is
// not there yet. An existing value is the user's choice and is left untouched.
func addTopLevelTomlString(tomlText, key, value string) (content string, added bool) {
	if hasTopLevelTomlKey(tomlText, key) {
		return tomlText, false
	}
	lines := strings.Split(tomlText, "\n")
	end := firstSectionIndex(lines)
	// Insert after the last non-blank top-level line so the key stays with its neighbours.
	insertAt := end
	for insertAt > 0 && strings.TrimSpace(lines[insertAt-1]) == "" {
		insertAt--
	}
	entry := tomlKey(key) + " = " + tomlQuote(value)
	after := lines[insertAt:]
	next := append([]string{}, lines[:insertAt]...)
	next = append(next, entry)
	if end < len(lines) && len(after) > 0 && strings.TrimSpace(after[0]) != "" {
		next = append(next, "")
	}
	next = append(next, after...)
	content = strings.Join(next, "\n")
	if !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	return content, true
}

var anyTableHeader = regexp.MustCompile(`^\s*\[`)

// tableBody is the line range [start, end) of the body of `[table]`. ok is false when the table is absent.
func tableBody(lines []string, table string) (start, end int, ok bool) {
	header := regexp.MustCompile(`^\s*\[` + regexp.QuoteMeta(table) + `\]\s*(#.*)?$`)
	at := -1
	for i, line := range lines {
		if header.MatchString(line) {
			at = i
			break
		}
	}
	if at == -1 {
		return 0, 0, false
	}
	end = at + 1
	for end < len(lines) && !anyTableHeader.MatchString(lines[end]) {
		end++
	}
	return at + 1, end, true
}

// readTomlTableBoolean reads a boolean from `[table]`. ok is false when the
// table or key is absent or the value is not a boolean.
func readTomlTableBoolean(tomlText, table, key string) (value bool, ok bool) {
	lines := strings.Split(tomlText, "\n")
	start, end, found := tableBody(lines, table)
	if !found {
		return false, false
	}
	pattern := topLevelKeyPattern(key)
	for _, line := range lines[start:end] {
		m := pattern.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		switch tomlValue(m[1]) {
		case "true":
			return true, true
		case "false":
			return false, true
		}
		return false, false
	}
	return false, false
}

// addTomlTableBoolean adds `key = value` under `[table]` when the key is not
// there yet, creating the table at the end if needed. An existing value is the
// user's choice and is left untouched.
func addTomlTableBoolean(tomlText, table, key string, value bool) (content string, added bool) {
	lines := strings.Split(tomlText, "\n")
	entry := tomlKey(key) + " = " + strconv.FormatBool(value)
	start, end, found := tableBody(lines, table)
	if !found {
		base := strings.TrimRightFunc(tomlText, unicode.IsSpace)
		gap := ""
		if base != "" {
			gap = "\n\n"
		}
		return base + gap + "[" + table + "]\n" + entry + "\n", true
	}
	pattern := topLevelKeyPattern(key)
	for _, line := range lines[start:end] {
		if pattern.MatchString(line) {
			return tomlText, false
		}
	}
	insertAt := end
	for insertAt > start && strings.TrimSpace(lines[insertAt-1]) == "" {
		insertAt--
	}
	next := append([]string{}, lines[:insertAt]...)
	next = append(next, entry)
	next = append(next, lines[insertAt:]...)
	return strings.Join(next, "\n"), true
}
