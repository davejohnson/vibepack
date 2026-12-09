import { describe, expect, it } from "vitest";
import { parseCodexMcpServer, upsertCodexConfigToml } from "../src/mcp/toml.js";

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
