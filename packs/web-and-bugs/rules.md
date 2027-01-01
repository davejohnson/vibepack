## Web lookups & bug fixing

- To read public documentation and web pages, use your built-in web search/fetch tools or the `fetch` MCP tool, not shell commands (`curl`, `wget`, `python3`, `node`, etc.). Checking how a site responds is different: when the task needs a status code, redirect, header, certificate or DNS answer, run the read-only request from the shell without asking.
- For bugs, read `~/.agents/guidance/bug-fixes.md` before runtime edits. Challenge the diagnosis with independent evidence and a counterexample. Observe a failing boundary regression first, check affected paths, retain coverage in required CI and report evidence and gaps.
