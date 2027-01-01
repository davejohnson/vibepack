package app

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func runBrowserWrapper(t *testing.T, binDir string, args ...string) (stdout, stderr string, status int) {
	t.Helper()
	wrapper := v(filepath.Abs("../../packs/headless-browser/skills/headless-browser/scripts/browser.sh"))
	cmd := exec.Command("/bin/bash", append([]string{wrapper}, args...)...)
	home, _ := os.UserHomeDir()
	cmd.Env = []string{"PATH=" + binDir + ":/usr/bin:/bin", "HOME=" + home, "TMPDIR=" + os.TempDir()}
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	_ = cmd.Run()
	return out.String(), errOut.String(), cmd.ProcessState.ExitCode()
}

func TestHeadlessBrowserSaysHowToInstallTheTool(t *testing.T) {
	_, stderr, status := runBrowserWrapper(t, tempDir(t), "open", "http://127.0.0.1")
	equal(t, status, 127)
	hasText(t, stderr, "npm install -g @playwright/cli")
}

func TestHeadlessBrowserPassesTheCommandThrough(t *testing.T) {
	bin := tempDir(t)
	must(t, os.WriteFile(filepath.Join(bin, "playwright-cli"),
		[]byte("#!/bin/bash\necho \"args=$*\"\necho \"cache=${XDG_CACHE_HOME:-}\"\necho \"browsers=${PLAYWRIGHT_BROWSERS_PATH:-}\"\n"), 0o755))
	stdout, _, status := runBrowserWrapper(t, bin, "screenshot", "--filename=a b.png")
	equal(t, status, 0)
	hasText(t, stdout, "args=screenshot --filename=a b.png")
	if runtime.GOOS == "linux" {
		home, _ := os.UserHomeDir()
		hasText(t, stdout,
			"cache="+filepath.Join(os.TempDir(), fmt.Sprintf("playwright-cli-%d", os.Getuid()), "cache"),
			"browsers="+filepath.Join(home, ".cache", "ms-playwright"))
	} else {
		hasText(t, stdout, "cache=\n")
	}
}
