---
name: headless-browser
description: Load and drive a web page in a browser with no window, from the shell. Read what rendered, console errors and network requests, take screenshots, and click through a flow. Use to confirm a page or UI change really works, to test a sign-in or callback flow, or whenever a task needs a browser on a machine with no screen (a remote box, ssh, a sandbox). Not for showing the user a page (give them a link), and not for running a project's existing browser test suite (use the project's own test command).
---

# Check a page in a headless browser

One command drives a real Chromium with no window:

```bash
~/.agents/skills/headless-browser/scripts/browser.sh <command> [options]
```

It passes everything to Microsoft's `playwright-cli` and keeps the browser's
session files where a sandbox can write them. Run it with `--help` for the full
command list.

## Run the whole check as one shell command

A sandbox may stop the browser when a shell command ends, so open, act and
close in a single command:

```bash
b=~/.agents/skills/headless-browser/scripts/browser.sh
shots="$(mktemp -d)"
$b open http://127.0.0.1:3000/ >/dev/null \
  && $b eval "document.title" \
  && $b console warning \
  && $b requests \
  && $b screenshot --filename="$shots/home.png"
$b close
```

If the page comes from a local dev server, start the server in that same
command and stop it at the end.

## Commands you will use most

- `open <url>`, `goto <url>`, `close`
- `snapshot` lists the page's elements with a ref for each. `find <text>`
  searches it. Act on a ref with `click <ref>`, `fill <ref> <text>`,
  `select <ref> <value>`, `check <ref>`.
- `eval "<javascript>"` reads a value from the page.
- `console [min-level]` and `requests` show errors and network calls since the
  page loaded.
- `screenshot --filename=<file>`, with `--full-page` for the whole page. Look
  at the image before you describe the page.

## Rules

- The browser has no window and the user cannot see it. Never run `xdg-open`
  or `open` to show a page: on a remote machine it opens on a screen nobody is
  watching. Give the user the link.
- Each command writes page snapshots to a `.playwright-cli` folder in the
  current directory. Delete it when you finish and never commit it. Save
  screenshots to a temp folder unless the user asked for them in the project.
- Use test accounts and local or preview sites. Do not sign in to a real
  account or type the user's passwords, and do not submit anything that sends,
  buys or deletes on a live site without the user's go-ahead.
- Report what you observed: the page loaded or not, the errors you saw, what
  the screenshot shows. Say plainly what you did not check.

## If it does not start

- `playwright-cli is not installed`: run
  `npm install -g @playwright/cli && playwright-cli install-browser chromium`.
- `Chromium distribution 'chrome' is not found`: the machine has no Google
  Chrome. Add `--browser=chromium` to `open`, after
  `playwright-cli install-browser chromium` if Chromium is missing too.
- Missing system libraries on Linux: `playwright-cli install-browser chromium
  --with-deps` needs an administrator password, so ask the user to run it.
