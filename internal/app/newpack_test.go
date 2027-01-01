package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func publishProblems(t *testing.T, dir string) string {
	t.Helper()
	return strings.Join(v(runPublish(dir, nil)).Problems, " ")
}

func TestNewCreatesAStarterPackThatLoads(t *testing.T) {
	result := v(runNew("my-pack", tempDir(t), nil))
	equal(t, result.Files, []string{"README.md", "guidance/example.md", "rules.md", "skills/example-skill/SKILL.md", "vibepack.json"})
	pack := v(loadPackFromDir(result.Dir, "local:.", nil))
	equal(t, pack.Manifest.Name, "my-pack")
	equal(t, pack.Manifest.Version, "0.1.0")
	equal(t, len(pack.Rules), 1)
	equal(t, skillNames(pack.Skills), []string{"example-skill"})
	equal(t, len(pack.Guidance), 1)
	equal(t, pack.Guidance[0].RelativePath, "example.md")
	equal(t, result.GitInitialized, true)
}

func TestNewReadmeManifestExampleIsValidJSON(t *testing.T) {
	result := v(runNew("my-pack", tempDir(t), nil))
	readme := read(t, filepath.Join(result.Dir, "README.md"))
	example := regexp.MustCompile("(?s)```json\n(.*?)```").FindStringSubmatch(readme)[1]
	parsed := v(ParseJSON([]byte(example))).(*OMap)
	equal(t, parsed.Keys(), []string{"mcps", "guardrails", "prerequisites"})
	var manifest PackManifest
	must(t, json.Unmarshal([]byte(example), &manifest))
}

func TestNewRefusesBadNamesAndUsedFolders(t *testing.T) {
	cwd := tempDir(t)
	_, err := runNew("My Pack", cwd, nil)
	wantErr(t, err, "not a usable pack name")
	_, err = runNew("../escape", cwd, nil)
	wantErr(t, err, "not a usable pack name")
	v(runNew("taken", cwd, nil))
	_, err = runNew("taken", cwd, nil)
	wantErr(t, err, "already exists")
}

func TestNewCopiesAnExistingPackThatInstallsTheSameThings(t *testing.T) {
	for _, builtin := range []string{"web-and-bugs", "working-agreements", "cross-review", "headless-browser"} {
		source := v(loadBuiltinPack(builtin))
		result := v(runNew("mine", tempDir(t), &source))
		copied := v(loadPackFromDir(result.Dir, "local:.", nil))

		equal(t, result.BasedOn, "builtin:"+builtin)
		equal(t, copied.Manifest.Name, "mine")
		equal(t, describePackContents(copied), describePackContents(source), builtin)
		equal(t, len(copied.Rules), len(source.Rules), builtin)
		for i, rule := range source.Rules {
			equal(t, copied.Rules[i].Content, strings.TrimSpace(rule.Content), builtin)
		}
		equal(t, copied.Mcps, source.Mcps, builtin)
		equal(t, copied.Guardrails, source.Guardrails, builtin)
		hasText(t, read(t, filepath.Join(result.Dir, "README.md")), "builtin:"+builtin)
		// A copy of a real pack has no placeholders, so nothing about starters blocks publishing.
		noText(t, publishProblems(t, result.Dir), "starter examples")
	}
}

func TestNewStarterCannotBePublishedUntilTheExamplesAreReplaced(t *testing.T) {
	dir := v(runNew("my-pack", tempDir(t), nil)).Dir
	hasText(t, publishProblems(t, dir), "starter examples")

	must(t, os.RemoveAll(filepath.Join(dir, "guidance")))
	must(t, os.Rename(filepath.Join(dir, "skills", "example-skill"), filepath.Join(dir, "skills", "tidy")))
	write(t, filepath.Join(dir, "rules.md"), "Run the tests before saying a change works.\n")
	noText(t, publishProblems(t, dir), "starter examples")
}
