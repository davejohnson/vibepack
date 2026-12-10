// Serves the built site (site/out). No dependencies: the site is a handful of
// static files, so a small server keeps the deployed image simple.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000"
};

/** Maps a request path to a file inside rootDir, or null when it is not one. */
export function resolveFile(rootDir, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const root = path.resolve(rootDir);
  const full = path.resolve(root, `.${path.posix.normalize(`/${relative}`)}`);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  try {
    // Follow links before the final check so nothing outside the site is served.
    const real = fs.realpathSync(full);
    const realRoot = fs.realpathSync(root);
    if (!real.startsWith(realRoot + path.sep) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

export function createSiteServer(rootDir) {
  return http.createServer((req, res) => {
    const send = (status, headers, body) => {
      res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(405, { Allow: "GET, HEAD", "Content-Type": TYPES[".txt"] }, "Method not allowed\n");
    }
    const urlPath = (req.url ?? "/").split("?")[0];
    if (urlPath === "/healthz") return send(200, { "Content-Type": TYPES[".txt"], "Cache-Control": "no-store" }, "ok\n");

    const file = resolveFile(rootDir, urlPath);
    if (!file) {
      return send(404, { "Content-Type": TYPES[".txt"], "Cache-Control": "no-store" }, "Not found. The site is one page: /\n");
    }
    const ext = path.extname(file);
    const body = fs.readFileSync(file);
    send(
      200,
      {
        "Content-Type": TYPES[ext] ?? "application/octet-stream",
        "Content-Length": body.length,
        // Fonts never change in place; pages and styles are short-lived so a deploy shows up quickly.
        "Cache-Control": ext === ".woff2" ? "public, max-age=2592000" : "public, max-age=300"
      },
      body
    );
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
  if (!fs.existsSync(path.join(rootDir, "index.html"))) {
    console.error("site/out/index.html is missing. Build the site first: npm run build --prefix site");
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 8080);
  createSiteServer(rootDir).listen(port, "0.0.0.0", () => console.log(`vibepack site listening on ${port}`));
}
