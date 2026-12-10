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
const { describePackContents } = await import(path.join(root, "dist", "packs", "describe.js"));
const { loadPack } = await import(path.join(root, "dist", "packs", "loader.js"));
const contents = (pack) => describePackContents(pack).map((c) => [c.label, c.detail]);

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

// Packs listed after review. Each entry is { "ref": "gh:owner/repo" }.
const listedRefs = JSON.parse(fs.readFileSync(path.join(here, "directory.json"), "utf8"));
const cacheDir = path.join(here, ".cache");
const listed = listedRefs.map(({ ref }) => {
  const loaded = loadPack(ref, { homeDir: cacheDir, packsCacheDir: path.join(cacheDir, "packs"), refresh: true });
  const hasManifest = loaded.rootDir && fs.existsSync(path.join(loaded.rootDir, "vibepack.json"));
  return {
    name: ref.replace(/^gh:/, ""),
    ref,
    version: loaded.manifest.version,
    description: hasManifest ? (loaded.manifest.description ?? "") : "",
    starter: false,
    contents: contents(loaded)
  };
});

const command = (text, label = "Copy") =>
  `<span class="cmd"><code>${esc(text)}</code><button type="button" data-copy="${esc(text)}">${label}</button></span>`;

const rowsFor = (items) => items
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
const packRows = rowsFor(packs);
const tableHead = `<thead>
        <tr><th scope="col">Pack</th><th scope="col">What it installs</th><th scope="col" class="num">Version</th></tr>
      </thead>`;
const listedSheet = listed.length
  ? `
  <section class="sheet community" id="community">
    <div class="sheet-head">
      <h2>From other people</h2>
      <p>${listed.length === 1 ? "One pack" : `${listed.length} packs`} published by their authors and checked before listing. Each is read from its repository when this page is built.</p>
    </div>
    <table>
      ${tableHead}
      <tbody>${rowsFor(listed)}
      </tbody>
    </table>
  </section>
`
  : "";

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>vibepack: the same agent setup in Claude Code, Codex and Antigravity</title>
<meta name="description" content="A command-line tool that writes one set of rules, skills, MCP servers and guardrails into Claude Code, Codex and Antigravity, with every version pinned.">
<meta name="color-scheme" content="light dark">
<script>try { var t = localStorage.getItem("theme"); if (t === "dark" || t === "light") document.documentElement.dataset.theme = t; } catch (e) {}</script>
<link rel="preload" href="fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="site.css">
</head>
<body>
<header class="top">
  <a class="mark" href="/">vibepack</a>
  <nav aria-label="Site">
    <a href="#packs">Packs</a>
    <a href="#follow">Follow a pack</a>
    <a href="#publish">Publish your own</a>
    <a href="${repoUrl}">Source on GitHub</a>
    <button class="theme" type="button" hidden></button>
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
      ${tableHead}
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

${listedSheet}
  <section class="follow publish" id="publish">
    <div class="follow-intro">
      <h2>Publish your own</h2>
      <p>A pack is a folder of plain text files in a GitHub repository. You publish it by pushing. There is nothing to upload and no account to create here.</p>
      <p>${
        listed.length
          ? "Listed packs appear on this page once someone has read them."
          : "Listed packs will appear on this page once someone has read them. None are listed yet."
      }</p>
    </div>
    <ol>
      <li>
        <h3>Start one</h3>
        ${command("npx vibepack new my-pack")}
        <p>Creates a folder with a working example of each part, and a readme that explains them. Keep the parts you want and delete the rest. A pack with one skill is still a pack.</p>
        <dl class="parts">
          <div><dt><code>rules.md</code></dt><dd><b>Rules.</b> Standing instructions every agent reads at the start of every session. Keep them short.</dd></div>
          <div><dt><code>skills/</code></dt><dd><b>Skills.</b> Instructions for one kind of task. An agent loads a skill only when the task matches its description, so it can be long.</dd></div>
          <div><dt><code>guidance/</code></dt><dd><b>Guidance.</b> Longer reference notes, such as a checklist. Agents read one when a rule points to it.</dd></div>
          <div><dt><code>vibepack.json</code></dt><dd><b>The label.</b> The pack's name, version and description, plus anything that is not a text file: MCP servers to install, commands agents must ask before running, and tools the pack needs.</dd></div>
        </dl>
        <p>Or start from a pack you already like. This makes an editable copy of it under your own name:</p>
        ${command("npx vibepack new my-pack --from gh:owner/repo")}
      </li>
      <li>
        <h3>Check it</h3>
        ${command("npx vibepack publish")}
        <p>Run it inside the folder once you have pushed it to GitHub. It shows what followers will get, flags anything that would stop them, and prints the line they use to follow you. It changes nothing and sends nothing.</p>
      </li>
      <li>
        <h3>Share it</h3>
        <p class="first">Give people the follow line. If the repository is public, the same command also prints a link that asks for the pack to be listed here.</p>
      </li>
    </ol>
  </section>
</main>

<footer>
  <p>vibepack ${esc(pkg.version)}, MIT licensed. <a href="${repoUrl}">Source and issues on GitHub</a>.</p>
</footer>

<script>
(() => {
  const root = document.documentElement;
  const button = document.querySelector(".theme");
  const system = matchMedia("(prefers-color-scheme: dark)");
  const current = () => root.dataset.theme || (system.matches ? "dark" : "light");
  const label = () => {
    button.textContent = current() === "dark" ? "Day" : "Night";
    button.setAttribute("aria-label", current() === "dark" ? "Switch to day colours" : "Switch to night colours");
  };
  button.hidden = false;
  label();
  system.addEventListener("change", label);
  button.addEventListener("click", () => {
    root.dataset.theme = current() === "dark" ? "light" : "dark";
    try { localStorage.setItem("theme", root.dataset.theme); } catch {}
    label();
  });
})();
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
