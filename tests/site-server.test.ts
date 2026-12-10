import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module without type declarations
import { createSiteServer } from "../site/serve.mjs";

let base = "";
let server: ReturnType<typeof createSiteServer>;
let dir = "";

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibepack-site-"));
  const root = path.join(dir, "out");
  fs.mkdirSync(path.join(root, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><title>home</title>");
  fs.writeFileSync(path.join(root, "site.css"), "body{}");
  fs.writeFileSync(path.join(root, "fonts", "a.woff2"), "font");
  fs.writeFileSync(path.join(dir, "secret.txt"), "outside the site");
  fs.symlinkSync(path.join(dir, "secret.txt"), path.join(root, "link.txt"));
  server = createSiteServer(root);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Sends the path exactly as written; fetch would tidy ../ away before it left. */
async function raw(pathname: string, method = "GET") {
  const http = await import("node:http");
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const req = http.request(`${base}`, { path: pathname, method }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("site server", () => {
  it("serves the page, styles and fonts with the right types and security headers", async () => {
    const home = await raw("/");
    expect(home.status).toBe(200);
    expect(home.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(home.body).toContain("<title>home</title>");
    expect(home.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(home.headers["x-content-type-options"]).toBe("nosniff");

    expect((await raw("/site.css?v=1")).headers["content-type"]).toBe("text/css; charset=utf-8");
    const font = await raw("/fonts/a.woff2");
    expect(font.headers["content-type"]).toBe("font/woff2");
    expect(font.headers["cache-control"]).toContain("max-age=2592000");
  });

  it("answers the health check and HEAD requests", async () => {
    expect((await raw("/healthz")).body).toBe("ok\n");
    const head = await raw("/", "HEAD");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
  });

  it("never serves anything outside the site folder", async () => {
    for (const attempt of [
      "/../secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e/secret.txt",
      "/fonts/../../secret.txt",
      "/..%5csecret.txt",
      "/link.txt",
      "/%00",
      "/%E0%A4%A"
    ]) {
      const res = await raw(attempt);
      expect(res.status, attempt).toBe(404);
      expect(res.body, attempt).not.toContain("outside the site");
    }
  });

  it("returns 404 for missing pages and folders, and refuses other methods", async () => {
    expect((await raw("/nope")).status).toBe(404);
    expect((await raw("/fonts")).status).toBe(404);
    expect((await raw("/fonts/")).status).toBe(404);
    expect((await raw("/", "POST")).status).toBe(405);
  });
});
