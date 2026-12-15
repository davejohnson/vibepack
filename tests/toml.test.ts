import { describe, expect, it } from "vitest";
import {
  addTomlTableBoolean,
  addTopLevelTomlString,
  hasTopLevelTomlKey,
  parseCodexMcpServer,
  readTomlTableBoolean,
  readTopLevelTomlString,
  upsertCodexConfigToml
} from "../src/mcp/toml.js";

const SAMPLE_CODEX_TOML = `model = "gpt-5.4"

[mcp_servers.hypervibe-local]
command = "/usr/local/bin/node"
args = ["/Users/dave/projects/hypervibe/dist/mcp.js"]

[mcp_servers.hypervibe-local.tools.deploy]
approval_mode = "approve"

[mcp_servers.fetch]
command = "uvx"
args = ["mcp-server-fetch"]

[mcp_servers.openaiDeveloperDocs]
url = "https://developers.openai.com/mcp"
`;

describe("Codex config.toml surgical MCP upserter", () => {
  it("updates managed MCPs in place, adds new ones, and preserves unmanaged servers and tool approvals", () => {
    const res = upsertCodexConfigToml(
      SAMPLE_CODEX_TOML,
      {
        fetch: { kind: "stdio", command: "uvx", args: ["mcp-server-fetch==0.6.2"] },
        context7: { kind: "stdio", command: "npx", args: ["-y", "@upstash/context7-mcp@1.4.0"] }
      },
      ["fetch"]
    );

    expect(res.updated).toEqual(["fetch"]);
    expect(res.added).toEqual(["context7"]);
    expect(res.removed).toEqual([]);

    // Unmanaged entries preserved intact
    expect(res.content).toContain('model = "gpt-5.4"');
    expect(res.content).toContain("[mcp_servers.hypervibe-local]");
    expect(res.content).toContain("[mcp_servers.hypervibe-local.tools.deploy]");
    expect(res.content).toContain("[mcp_servers.openaiDeveloperDocs]");

    // Managed entries pinned accurately
    expect(parseCodexMcpServer(res.content, "fetch")).toEqual({
      command: "uvx",
      args: ["mcp-server-fetch==0.6.2"],
      url: undefined
    });
    expect(parseCodexMcpServer(res.content, "context7")).toEqual({
      command: "npx",
      args: ["-y", "@upstash/context7-mcp@1.4.0"],
      url: undefined
    });
  });

  it("cleanly removes pruned managed MCPs without touching unmanaged ones", () => {
    const res = upsertCodexConfigToml(
      SAMPLE_CODEX_TOML,
      {},
      ["fetch"]
    );
    expect(res.removed).toEqual(["fetch"]);
    expect(parseCodexMcpServer(res.content, "fetch")).toBeNull();
    expect(res.content).toContain("[mcp_servers.hypervibe-local]");
    expect(res.content).toContain("[mcp_servers.openaiDeveloperDocs]");
  });
});

describe("top-level TOML string keys", () => {
  it("adds a missing key after the existing top-level keys, before the first section", () => {
    const res = addTopLevelTomlString(SAMPLE_CODEX_TOML, "approvals_reviewer", "auto_review");
    expect(res.added).toBe(true);
    expect(res.content.startsWith(`model = "gpt-5.4"\napprovals_reviewer = "auto_review"\n\n[mcp_servers.hypervibe-local]`)).toBe(true);
    expect(readTopLevelTomlString(res.content, "approvals_reviewer")).toBe("auto_review");
    // Everything after the insertion is untouched
    expect(res.content.endsWith(SAMPLE_CODEX_TOML.slice(SAMPLE_CODEX_TOML.indexOf("[mcp_servers.hypervibe-local]")))).toBe(true);
  });

  it("leaves an existing value alone, whatever it is", () => {
    const custom = `approvals_reviewer = "user" # my choice\nmodel = "gpt-5.4"\n`;
    const res = addTopLevelTomlString(custom, "approvals_reviewer", "auto_review");
    expect(res).toEqual({ content: custom, added: false });
    expect(readTopLevelTomlString(custom, "approvals_reviewer")).toBe("user");
  });

  it("handles an empty file and a file that starts with a section", () => {
    expect(addTopLevelTomlString("", "approvals_reviewer", "auto_review").content).toBe(
      `approvals_reviewer = "auto_review"\n`
    );
    const sectionFirst = `[tui]\ntheme = "dark"\n`;
    expect(addTopLevelTomlString(sectionFirst, "approvals_reviewer", "auto_review").content).toBe(
      `approvals_reviewer = "auto_review"\n\n[tui]\ntheme = "dark"\n`
    );
  });

  it("does not mistake a key inside a section, or a multi-line array, for the top level", () => {
    const inSection = `model = "x"\n\n[profiles.work]\napprovals_reviewer = "user"\n`;
    expect(hasTopLevelTomlKey(inSection, "approvals_reviewer")).toBe(false);
    expect(readTopLevelTomlString(inSection, "approvals_reviewer")).toBeNull();

    const multiLine = `notify = [\n  "a",\n  ["nested"],\n]\nmodel = "x"\n\n[tui]\n`;
    const res = addTopLevelTomlString(multiLine, "approvals_reviewer", "auto_review");
    expect(res.content).toBe(`notify = [\n  "a",\n  ["nested"],\n]\nmodel = "x"\napprovals_reviewer = "auto_review"\n\n[tui]\n`);
  });
});

describe("top-level keys in a config whose first section names a folder", () => {
  const trusted = `model = "m"\n\n[projects."/Users/me/projects/app"]\ntrust_level = "trusted"\n\n[notice]\nseen = true\n`;

  it("adds the key above the folder section, not inside it", () => {
    const res = addTopLevelTomlString(trusted, "sandbox_mode", "workspace-write");

    expect(res.content).toBe(
      `model = "m"\nsandbox_mode = "workspace-write"\n\n[projects."/Users/me/projects/app"]\ntrust_level = "trusted"\n\n[notice]\nseen = true\n`
    );
  });

  it("does not read a key inside the folder section as a top-level one", () => {
    const misplaced = `model = "m"\n\n[projects."/Users/me/projects/app"]\nsandbox_mode = "workspace-write"\n`;

    expect(readTopLevelTomlString(misplaced, "sandbox_mode")).toBeNull();
    expect(hasTopLevelTomlKey(misplaced, "sandbox_mode")).toBe(false);
  });
});

describe("codex table booleans", () => {
  it("adds a missing table at the end and reads the value back", () => {
    const res = addTomlTableBoolean(`model = "x"\n\n[tui]\ntheme = "dark"\n`, "sandbox_workspace_write", "network_access", true);
    expect(res.added).toBe(true);
    expect(res.content).toBe(`model = "x"\n\n[tui]\ntheme = "dark"\n\n[sandbox_workspace_write]\nnetwork_access = true\n`);
    expect(readTomlTableBoolean(res.content, "sandbox_workspace_write", "network_access")).toBe(true);
  });

  it("adds the key inside an existing table without touching its neighbours", () => {
    const existing = `[sandbox_workspace_write]\nwritable_roots = ["/data"]\n\n[tui]\ntheme = "dark"\n`;
    const res = addTomlTableBoolean(existing, "sandbox_workspace_write", "network_access", true);
    expect(res.content).toBe(`[sandbox_workspace_write]\nwritable_roots = ["/data"]\nnetwork_access = true\n\n[tui]\ntheme = "dark"\n`);
  });

  it("leaves an existing value alone, and ignores the same key in another table", () => {
    const off = `[sandbox_workspace_write]\nnetwork_access = false # my choice\n`;
    expect(addTomlTableBoolean(off, "sandbox_workspace_write", "network_access", true)).toEqual({ content: off, added: false });
    expect(readTomlTableBoolean(off, "sandbox_workspace_write", "network_access")).toBe(false);
    expect(readTomlTableBoolean(`[other]\nnetwork_access = true\n`, "sandbox_workspace_write", "network_access")).toBeNull();
  });
});
