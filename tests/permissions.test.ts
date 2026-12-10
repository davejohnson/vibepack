import { describe, expect, it } from "vitest";
import {
  compileAgyPermissions,
  compileClaudePermissions,
  compileCodexRules
} from "../src/permissions/compiler.js";
import type { GuardrailPolicy } from "../src/types.js";

const SAMPLE_POLICY: GuardrailPolicy = {
  mode: "auto",
  allow: [
    { cmd: ["gh", "pr", ["view", "list"]] },
    { cmd: ["git", "status"] }
  ],
  ask: [
    { cmd: ["git", "push"], withAnyFlag: ["--force", "-f"] },
    { cmd: ["git", "reset", "--hard"] },
    { cmd: ["find"], withAnyFlag: ["-delete", "-exec"] }
  ],
  allowMcp: ["fetch/*", "hypervibe/*"],
  askMcp: ["hypervibe/hv_deploy", "hypervibe/hv_apply"],
  denyMcp: ["hypervibe/hv_destroy"],
  allowNativeWeb: true
};

describe("permission guardrail compiler", () => {
  it("compiles Antigravity auto mode, MCP allow, and per-token regex safety prompts", () => {
    const out = compileAgyPermissions(SAMPLE_POLICY);
    expect(out.agentMode).toBe("auto");
    expect(out.allow).toContain("mcp(fetch/*)");
    expect(out.allow).toContain("mcp(hypervibe/*)");
    expect(out.ask).toContain("mcp(hypervibe/hv_deploy)");
    expect(out.ask).toContain("mcp(hypervibe/hv_apply)");
    expect(out.deny).toContain("mcp(hypervibe/hv_destroy)");
    expect(out.allow).toContain("command(gh pr view)");
    expect(out.allow).toContain("command(gh pr list)");
    expect(out.allow).toContain("command(git status)");
    expect(out.ask).toContain("command(git push --force)");
    expect(out.ask).toContain("command(git push -f)");
    expect(out.ask).toContain("command(regex:git push .* (--force|-f))");
    expect(out.ask).toContain("command(git reset --hard)");
    expect(out.ask).toContain("command(find -delete)");
  });

  it("compiles Claude Code auto mode, native web tools, and bash glob guardrails", () => {
    const out = compileClaudePermissions(SAMPLE_POLICY);
    expect(out.defaultMode).toBe("auto");
    expect(out.allow).toContain("WebSearch");
    expect(out.allow).toContain("WebFetch");
    expect(out.allow).toContain("mcp__fetch__*");
    expect(out.allow).toContain("mcp__hypervibe__*");
    expect(out.ask).toContain("mcp__hypervibe__hv_deploy");
    expect(out.ask).toContain("mcp__hypervibe__hv_apply");
    expect(out.deny).toContain("mcp__hypervibe__hv_destroy");
    expect(out.allow).toContain("Bash(gh pr view *)");
    expect(out.ask).toContain("Bash(git push *--force*)");
    expect(out.ask).toContain("Bash(git push -f *)");
    expect(out.ask).toContain("Bash(git push * -f *)");
    expect(out.ask).toContain("Bash(git reset --hard *)");
  });

  it("compiles Codex Starlark prefix_rule allow and prompt lines", () => {
    const out = compileCodexRules(SAMPLE_POLICY);
    expect(out).toContain('prefix_rule(pattern=["gh", "pr", ["view", "list"]], decision="allow")');
    expect(out).toContain('prefix_rule(pattern=["git", "status"], decision="allow")');
    expect(out).toContain('prefix_rule(pattern=["git", "push", "--force"], decision="prompt")');
    expect(out).toContain('prefix_rule(pattern=["git", "push", "-f"], decision="prompt")');
    expect(out).toContain('prefix_rule(pattern=["git", "reset", "--hard"], decision="prompt")');
  });
});
