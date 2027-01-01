import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createSiteServer } from "./serve.mjs";

let base = "";
let server;
let dir = "";

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibepack-site-"));
  const root = path.join(dir, "out");
  fs.mkdirSync(path.join(root, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><title>home</title>");
  fs.writeFileSync(path.join(root, "site.css"), "body{}");
  fs.writeFileSync(path.join(root, "fonts", "a.woff2"), "font");
  fs.writeFileSync(path.join(dir, "secret.txt"), "outside the site");
  fs.symlinkSync(path.join(dir, "secret.txt"), path.join(root, "link.txt"));
  server = createSiteServer(root);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Sends the path exactly as written; fetch would tidy ../ away before it left. */
function raw(pathname, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request(base, { path: pathname, method }, (res) => {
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
    assert.equal(home.status, 200);
    assert.equal(home.headers["content-type"], "text/html; charset=utf-8");
    assert.ok(home.body.includes("<title>home</title>"));
    assert.ok(home.headers["content-security-policy"].includes("default-src 'self'"));
    assert.equal(home.headers["x-content-type-options"], "nosniff");

    assert.equal((await raw("/site.css?v=1")).headers["content-type"], "text/css; charset=utf-8");
    const font = await raw("/fonts/a.woff2");
    assert.equal(font.headers["content-type"], "font/woff2");
    assert.ok(font.headers["cache-control"].includes("max-age=2592000"));
  });

  it("answers the health check and HEAD requests", async () => {
    assert.equal((await raw("/healthz")).body, "ok\n");
    const head = await raw("/", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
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
      assert.equal(res.status, 404, attempt);
      assert.ok(!res.body.includes("outside the site"), attempt);
    }
  });

  it("returns 404 for missing pages and folders, and refuses other methods", async () => {
    assert.equal((await raw("/nope")).status, 404);
    assert.equal((await raw("/fonts")).status, 404);
    assert.equal((await raw("/fonts/")).status, 404);
    assert.equal((await raw("/", "POST")).status, 405);
  });
});
