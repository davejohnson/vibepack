import { describe, expect, it } from "vitest";
import {
  compileMcpLauncher,
  resolveMcps,
  shouldInstallMcpForHarness,
  type FetchLike
} from "../src/mcp/resolver.js";
import { createEmptyLockfile } from "../src/config.js";
import type { McpSpec } from "../src/types.js";

function makeMockFetcher(versions: Record<string, string>): FetchLike {
  return async (url: string) => {
    for (const [key, version] of Object.entries(versions)) {
      if (url.includes(encodeURIComponent(key)) || url.includes(key)) {
        if (url.includes("npmjs.org")) {
          return { ok: true, status: 200, json: async () => ({ version }) };
        }
        return { ok: true, status: 200, json: async () => ({ info: { version } }) };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

describe("MCP version resolver and launcher compiler", () => {
  it("resolves and pins npm and PyPI versions in lockfile, then keeps pins until refresh", async () => {
    const specs: McpSpec[] = [
      { name: "fetch", transport: "pypi", package: "mcp-server-fetch", version: "latest", skipIfNative: ["web-fetch"] },
      { name: "context7", transport: "npm", package: "@upstash/context7-mcp", version: "latest" }
    ];

    const first = await resolveMcps(specs, createEmptyLockfile(), {
      fetcher: makeMockFetcher({
        "mcp-server-fetch": "0.6.2",
        "context7-mcp": "1.4.0"
      })
    });

    expect(first.pinned[0].resolvedVersion).toBe("0.6.2");
    expect(first.pinned[1].resolvedVersion).toBe("1.4.0");
    expect(first.changes).toHaveLength(2);

    const lockedLockfile = { schemaVersion: 1 as const, packs: {}, mcps: first.updatedLocks };

    // Without refresh, locked versions stay pinned even if upstream has newer versions
    const second = await resolveMcps(specs, lockedLockfile, {
      fetcher: makeMockFetcher({
        "mcp-server-fetch": "0.7.0",
        "context7-mcp": "1.5.0"
      })
    });
    expect(second.pinned[0].resolvedVersion).toBe("0.6.2");
    expect(second.pinned[1].resolvedVersion).toBe("1.4.0");
    expect(second.changes).toHaveLength(0);

    // With refresh (vibepack update), versions bump together in lockstep
    const updated = await resolveMcps(specs, lockedLockfile, {
      refresh: true,
      fetcher: makeMockFetcher({
        "mcp-server-fetch": "0.7.0",
        "context7-mcp": "1.5.0"
      })
    });
    expect(updated.pinned[0].resolvedVersion).toBe("0.7.0");
    expect(updated.pinned[1].resolvedVersion).toBe("1.5.0");
    expect(updated.changes).toEqual([
      { name: "fetch", packageName: "mcp-server-fetch", from: "0.6.2", to: "0.7.0" },
      { name: "context7", packageName: "@upstash/context7-mcp", from: "1.4.0", to: "1.5.0" }
    ]);
  });

  it("compiles pinned uvx, npx, command, and http launchers", () => {
    expect(
      compileMcpLauncher({
        name: "fetch",
        transport: "pypi",
        package: "mcp-server-fetch",
        resolvedVersion: "0.6.2",
        sourcePack: "builtin:web-and-bugs"
      })
    ).toEqual({
      kind: "stdio",
      command: "uvx",
      args: ["mcp-server-fetch==0.6.2"],
      env: undefined,
      envVars: undefined
    });

    expect(
      compileMcpLauncher({
        name: "context7",
        transport: "npm",
        package: "@upstash/context7-mcp",
        resolvedVersion: "1.4.0",
        sourcePack: "user"
      })
    ).toEqual({
      kind: "stdio",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp@1.4.0"],
      env: undefined,
      envVars: undefined
    });
  });

  it("respects native-capability skip unless forceAll is set", () => {
    const fetchMcp: McpSpec = {
      name: "fetch",
      transport: "pypi",
      package: "mcp-server-fetch",
      skipIfNative: ["web-fetch"]
    };
    expect(shouldInstallMcpForHarness(fetchMcp, "agy")).toBe(true);
    expect(shouldInstallMcpForHarness(fetchMcp, "codex")).toBe(true);
    expect(shouldInstallMcpForHarness(fetchMcp, "claude")).toBe(false);
    expect(shouldInstallMcpForHarness({ ...fetchMcp, forceAll: true }, "claude")).toBe(true);
  });
});
