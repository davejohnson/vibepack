package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func ensureDir(dir string) error { return os.MkdirAll(dir, 0o755) }

// pathExists is true for anything at the path, including a dangling symlink.
func pathExists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// fileExists follows symlinks, so a dangling link does not count.
func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func isSymlink(p string) bool {
	info, err := os.Lstat(p)
	return err == nil && info.Mode()&os.ModeSymlink != 0
}

func isDir(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

// readJSONFile decodes a file into out. It returns false when the file is absent.
func readJSONFile(path string, out any) (bool, error) {
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := jsonUnmarshal(raw, out); err != nil {
		return false, fmt.Errorf("%s: %w", path, err)
	}
	return true, nil
}

// writeFileAtomic replaces a file in one step. Without a mode it keeps the
// existing file's permissions.
func writeFileAtomic(path string, content string, mode os.FileMode) error {
	if err := ensureDir(filepath.Dir(path)); err != nil {
		return err
	}
	if mode == 0 {
		if info, err := os.Stat(path); err == nil {
			mode = info.Mode().Perm()
		}
	}
	tmp := fmt.Sprintf("%s.vibepack.%d.%d.tmp", path, os.Getpid(), time.Now().UnixMilli())
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		return err
	}
	if mode != 0 {
		if err := os.Chmod(tmp, mode); err != nil {
			return err
		}
	}
	return os.Rename(tmp, path)
}

func writeJSONAtomic(path string, data any, mode os.FileMode) error {
	return writeFileAtomic(path, StringifyJSON(data)+"\n", mode)
}

type BackupTracker struct {
	Root string
	Used bool
}

func isoNow() string { return jsISO(time.Now()) }

// jsISO formats a time the way Date.prototype.toISOString does.
func jsISO(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

func createBackupTracker(backupBaseDir string) *BackupTracker {
	stamp := strings.NewReplacer(":", "-", ".", "-").Replace(isoNow())[:19]
	return &BackupTracker{Root: filepath.Join(backupBaseDir, stamp)}
}

func backupPath(target, homeDir string, tracker *BackupTracker, dryRun bool) (string, error) {
	var rel string
	if strings.HasPrefix(target, homeDir+string(filepath.Separator)) {
		rel = target[len(homeDir)+1:]
	} else {
		rel = strings.TrimLeft(target, "/")
	}
	dest := filepath.Join(tracker.Root, rel)
	if !dryRun {
		if err := ensureDir(filepath.Dir(dest)); err != nil {
			return "", err
		}
		if err := os.Rename(target, dest); err != nil {
			return "", err
		}
		tracker.Used = true
	}
	return dest, nil
}

func expandTilde(input, homeDir string) string {
	if input == "~" {
		return homeDir
	}
	if strings.HasPrefix(input, "~/") {
		return filepath.Join(homeDir, input[2:])
	}
	return input
}

type ExecResult struct {
	OK     bool
	Status int
	Stdout string
	Stderr string
}

type ExecOptions struct {
	Cwd     string
	Env     []string
	Timeout time.Duration
}

func runCommand(cmd string, args []string, opts ExecOptions) ExecResult {
	timeout := opts.Timeout
	if timeout == 0 {
		timeout = 30 * time.Second
	}
	c := exec.Command(cmd, args...)
	c.Dir = opts.Cwd
	if opts.Env != nil {
		c.Env = opts.Env
	}
	var stdout, stderr strings.Builder
	c.Stdout = &stdout
	c.Stderr = &stderr
	status := 1
	if err := c.Start(); err == nil {
		timer := time.AfterFunc(timeout, func() { _ = c.Process.Kill() })
		err = c.Wait()
		timer.Stop()
		if err == nil {
			status = 0
		} else if c.ProcessState != nil && c.ProcessState.ExitCode() > 0 {
			status = c.ProcessState.ExitCode()
		}
	}
	return ExecResult{
		OK:     status == 0,
		Status: status,
		Stdout: strings.TrimSpace(stdout.String()),
		Stderr: strings.TrimSpace(stderr.String()),
	}
}

// whichCommand finds a command on PATH, or on envPath when one is given.
func whichCommand(cmd string, envPath string) string {
	c := exec.Command("which", cmd)
	if envPath != "" {
		env := []string{}
		for _, kv := range os.Environ() {
			if !strings.HasPrefix(kv, "PATH=") {
				env = append(env, kv)
			}
		}
		c.Env = append(env, "PATH="+envPath)
	}
	out, err := c.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
