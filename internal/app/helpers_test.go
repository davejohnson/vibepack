package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	SetBundledPacks(os.DirFS("../../packs"))
	os.Exit(m.Run())
}

func fakeWhich(cmd string) string { return "/usr/local/bin/" + cmd }

var offline = SyncOptions{Offline: true, Which: fakeWhich}

func tempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	must(t, err)
	return dir
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// v unwraps a call that must succeed; a failure stops the test with the error.
func v[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func wantErr(t *testing.T, err error, pattern string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected an error matching %q, got none", pattern)
	}
	if !regexp.MustCompile(pattern).MatchString(err.Error()) {
		t.Fatalf("error %q does not match %q", err.Error(), pattern)
	}
}

func equal[T any](t *testing.T, got, want T, what ...string) {
	t.Helper()
	if g, w := CompactJSON(got), CompactJSON(want); g != w {
		t.Fatalf("%s\n got: %s\nwant: %s", strings.Join(what, " "), g, w)
	}
}

func has(t *testing.T, items []string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !slices.Contains(items, w) {
			t.Fatalf("missing %q in %q", w, items)
		}
	}
}

func hasText(t *testing.T, text string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(text, w) {
			t.Fatalf("missing %q in:\n%s", w, text)
		}
	}
}

func noText(t *testing.T, text string, unwanted ...string) {
	t.Helper()
	for _, u := range unwanted {
		if strings.Contains(text, u) {
			t.Fatalf("unexpected %q in:\n%s", u, text)
		}
	}
}

func write(t *testing.T, path, content string) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(path), 0o755))
	must(t, os.WriteFile(path, []byte(content), 0o644))
}

func read(t *testing.T, path string) string {
	t.Helper()
	return string(v(os.ReadFile(path)))
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	full := append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)
	out, err := exec.Command("git", full...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %s", strings.Join(args, " "), out)
	}
	return strings.TrimSpace(string(out))
}

func commitAll(t *testing.T, dir string) {
	t.Helper()
	if !pathExists(filepath.Join(dir, ".git")) {
		git(t, dir, "init", "--quiet")
	}
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "--quiet", "-m", "pack")
}

// makeHome is a home folder with Claude Code present and a config following the given packs.
func makeHome(t *testing.T, packs []string) Paths {
	t.Helper()
	paths := ResolvePaths(tempDir(t))
	must(t, os.MkdirAll(paths.Claude.RootDir, 0o755))
	if packs != nil {
		config := createDefaultConfig([]string{"builtin:cross-review"})
		config.Packs = packs
		must(t, saveUserConfig(paths, &config))
	}
	return paths
}

func configPacks(t *testing.T, paths Paths) []string {
	t.Helper()
	return v(loadUserConfig(paths)).Packs
}

// jget reads a value out of a JSON file by key path; nil when any key is missing.
func jget(t *testing.T, file string, keys ...string) any {
	t.Helper()
	var value any = v(ParseJSON([]byte(read(t, file))))
	for _, key := range keys {
		object, ok := value.(*OMap)
		if !ok {
			return nil
		}
		value, _ = object.Get(key)
	}
	return value
}

func doctorMessages(t *testing.T, paths Paths) []string {
	t.Helper()
	report := v(runDoctor(paths, DoctorOptions{Which: func(cmd, _ string) string { return fakeWhich(cmd) }, SkipCrossReviewModelCheck: true}))
	equal(t, report.Failed, 0, formatDoctorReport(report))
	messages := []string{}
	for _, section := range report.Sections {
		for _, check := range section.Checks {
			messages = append(messages, check.Status+": "+check.Message)
		}
	}
	return messages
}

func actionsOn(report SyncReport, target string) int {
	count := 0
	for _, action := range report.Actions {
		if action.Target == target {
			count++
		}
	}
	return count
}
