import { execFileSync, spawnSync } from "node:child_process";

export interface ExecResult {
  ok: boolean;
  status: number;
  stdout: string;
  stderr: string;
}

export function runCommand(
  cmd: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
): ExecResult {
  const res = spawnSync(cmd, args, {
    cwd: options?.cwd,
    env: options?.env ?? process.env,
    encoding: "utf8",
    timeout: options?.timeoutMs ?? 30_000
  });
  return {
    ok: res.status === 0,
    status: res.status ?? 1,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim()
  };
}

export function whichCommand(cmd: string, envPath?: string): string | null {
  try {
    const out = execFileSync("which", [cmd], {
      encoding: "utf8",
      env: envPath ? { ...process.env, PATH: envPath } : process.env,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}
