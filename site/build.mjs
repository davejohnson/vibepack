// Builds the static vibepack.dev site into site/out.
// Pack details come from the built CLI, so the page cannot drift from what
// `vibepack init` really installs. Run `npm run build` in the repo root first.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const out = path.join(here, "out");

const { listBuiltinPacks, loadBuiltinPack, DEFAULT_BUILTIN_PACKS } = await import(
  path.join(root, "dist", "packs", "builtins.js")
);
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const repoUrl = "https://github.com/davejohnson/vibepack";

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const list = (items) =>
  items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

function contents(pack) {
  const lines = [];
  if (pack.rules.length) {
    lines.push(["Rules", `${plural(pack.rules.length, "set", "sets")} of standing instructions`]);
  }
  if (pack.skills.length) {
    lines.push(["Skills", list(pack.skills.map((s) => s.name))]);
  }
  if (pack.guidance.length) {
    lines.push(["Guidance", list(pack.guidance.map((g) => g.relativePath))]);
  }
  if (pack.mcps.length) {
    lines.push([
      "MCP servers",
      list(pack.mcps.map((m) => `${m.name} (${m.package ?? m.url ?? m.command}, version pinned)`))
    ]);
  }
  const g = pack.guardrails;
  if (g) {
    const parts = [];
    if (g.mode) parts.push(`turns on ${g.mode} mode`);
    if (g.ask?.length) parts.push(`asks before ${plural(g.ask.length, "destructive command", "destructive commands")}`);
    if (g.allow?.length) parts.push(`pre-approves ${plural(g.allow.length, "routine command", "routine commands")}`);
    if (g.allowMcp?.length) parts.push(`allows its own MCP server`);
    if (parts.length) lines.push(["Permissions", parts.join("; ")]);
  }
  if (pack.prerequisites.length) {
    lines.push(["Needs", list(pack.prerequisites.map((p) => (p.required ? p.cmd : `${p.cmd} (optional)`)))]);
  }
  return lines;
}

const starters = new Set(DEFAULT_BUILTIN_PACKS);
const packs = listBuiltinPacks().map((m) => {
  const loaded = loadBuiltinPack(m.name);
  return {
    name: m.name,
    ref: `builtin:${m.name}`,
    version: m.version,
    description: m.description,
    starter: starters.has(`builtin:${m.name}`),
    contents: contents(loaded)
  };
});

const command = (text, label = "Copy") =>
  `<span class="cmd"><code>${esc(text)}</code><button type="button" data-copy="${esc(text)}">${label}</button></span>`;

const packRows = packs
  .map(
    (p) => `
        <tr>
          <th scope="row">
            <span class="pack-name">${esc(p.name)}</span>
            <span class="pack-desc">${esc(p.description)}</span>
          </th>
          <td>
            <dl>
              ${p.contents.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("\n              ")}
              <div class="get"><dt>Get it</dt><dd>${
                p.starter ? "Installed by <code>init</code>" : command(`npx vibepack add ${p.ref}`)
              }</dd></div>
            </dl>
          </td>
          <td class="num" data-label="Version">${esc(p.version)}</td>
        </tr>`
  )
  .join("");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>vibepack: the same agent setup in Claude Code, Codex and Antigravity</title>
<meta name="description" content="A command-line tool that writes one set of rules, skills, MCP servers and guardrails into Claude Code, Codex and Antigravity, with every version pinned.">
<link rel="preload" href="fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="site.css">
</head>
<body>
<header class="top">
  <a class="mark" href="/">vibepack</a>
  <nav aria-label="Site">
    <a href="#packs">Packs</a>
    <a href="#follow">Follow a pack</a>
    <a href="${repoUrl}">Source on GitHub</a>
  </nav>
</header>

<main>
  <section class="lead">
    <div class="pitch">
      <h1>The same agent setup in Claude Code, Codex and Antigravity</h1>
      <p>vibepack is a command-line tool. You declare your rules, skills, MCP servers and guardrails once. It writes them into each agent's own settings and pins every version in a lockfile, so all three change together or not at all.</p>
      <p class="try">${command("npx vibepack init --dry-run")}<span class="aside">Shows every change it would make. Writes nothing.</span></p>
    </div>

    <aside class="label" aria-label="How vibepack delivers your setup">
      <div class="from">
        <h2>From</h2>
        <p>One config file<br><code>~/.config/vibepack/config.json</code></p>
      </div>
      <div class="to">
        <h2>Ship to</h2>
        <ul>
          <li><b>Claude Code</b><code>claude</code></li>
          <li><b>Codex</b><code>codex</code></li>
          <li><b>Antigravity</b><code>agy</code></li>
        </ul>
      </div>
      <p class="handling">Your sign-ins, secrets and any MCP servers you set up by hand are left where they are.</p>
    </aside>
  </section>

  <section class="sheet" id="packs">
    <div class="sheet-head">
      <h2>Packing list</h2>
      <p>A pack is a bundle of agent setup. These ${packs.length} ship with vibepack ${esc(pkg.version)}. Each line shows exactly what the pack puts on your machine.</p>
    </div>
    <table>
      <thead>
        <tr><th scope="col">Pack</th><th scope="col">What it installs</th><th scope="col" class="num">Version</th></tr>
      </thead>
      <tbody>${packRows}
      </tbody>
    </table>
  </section>

  <section class="follow" id="follow">
    <div class="follow-intro">
      <h2>Follow someone else's pack</h2>
      <p>A pack is a GitHub repository. Following one means adding it once, then choosing when to take its changes.</p>
      <p class="caution">Read a pack before you add it. It can give your agents new instructions, new MCP servers and new command permissions.</p>
    </div>
    <ol>
      <li>
        <h3>Add it</h3>
        ${command("npx vibepack add gh:owner/repo")}
        <p>End with <code>@v1.2.0</code> or a commit to hold the pack at that point.</p>
      </li>
      <li>
        <h3>See what moved</h3>
        ${command("npx vibepack update --dry-run")}
        <p>Lists the packs and MCP servers with newer versions than the ones you pinned.</p>
      </li>
      <li>
        <h3>Take the update</h3>
        ${command("npx vibepack update")}
        <p>Pins the new versions and writes them to every agent in one go.</p>
      </li>
    </ol>
  </section>

  <section class="publish">
    <h2>Publish your own</h2>
    <div>
      <p>Put a <code>skills</code> folder, a <code>guidance</code> folder, or both in a repository, and anyone can add it by name. Include a <code>vibepack.json</code> when the pack also carries rules, MCP servers or guardrails.</p>
      <p>There is no directory of community packs here yet. For now, sharing a pack means sharing its repository name.</p>
    </div>
  </section>
</main>

<footer>
  <p>vibepack ${esc(pkg.version)}, MIT licensed. <a href="${repoUrl}">Source and issues on GitHub</a>.</p>
</footer>

<script>
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-copy]");
  if (!b) return;
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    b.textContent = "Copied";
  } catch {
    b.textContent = "Select and copy";
  }
  setTimeout(() => (b.textContent = "Copy"), 1600);
});
</script>
</body>
</html>
`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
fs.writeFileSync(path.join(out, "index.html"), html);
fs.copyFileSync(path.join(here, "site.css"), path.join(out, "site.css"));
const fonts = {
  "archivo.woff2": "@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2",
  "plex-mono.woff2": "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2"
};
for (const [name, src] of Object.entries(fonts)) {
  fs.copyFileSync(path.join(here, "node_modules", src), path.join(out, "fonts", name));
}
console.log(`Built ${packs.length} packs into ${path.relative(root, out)}`);
