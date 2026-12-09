import fs from "node:fs";
import path from "node:path";

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function pathExists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function readJsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

export function writeFileAtomic(filePath: string, content: string, mode?: number): void {
  ensureDir(path.dirname(filePath));
  let preservedMode = mode;
  if (preservedMode === undefined && fs.existsSync(filePath)) {
    try {
      preservedMode = fs.statSync(filePath).mode & 0o777;
    } catch {
      // ignore
    }
  }
  const tmpPath = `${filePath}.vibepack.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  if (preservedMode !== undefined) {
    fs.chmodSync(tmpPath, preservedMode);
  }
  fs.renameSync(tmpPath, filePath);
}

export function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, mode);
}

export interface BackupTracker {
  root: string;
  used: boolean;
}

export function createBackupTracker(backupBaseDir: string): BackupTracker {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return {
    root: path.join(backupBaseDir, stamp),
    used: false
  };
}

export function backupPath(
  targetPath: string,
  homeDir: string,
  tracker: BackupTracker,
  dryRun: boolean
): string {
  const rel = targetPath.startsWith(`${homeDir}${path.sep}`)
    ? targetPath.slice(homeDir.length + 1)
    : targetPath.replace(/^\/+/, "");
  const dest = path.join(tracker.root, rel);
  if (!dryRun) {
    ensureDir(path.dirname(dest));
    fs.renameSync(targetPath, dest);
    tracker.used = true;
  }
  return dest;
}

export function expandTilde(input: string, homeDir: string): string {
  if (input === "~") return homeDir;
  if (input.startsWith("~/")) return path.join(homeDir, input.slice(2));
  return input;
}
