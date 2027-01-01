## Git & GitHub hygiene

- Keep the main git checkout on the default branch; use a separate `git worktree` for feature or task branches.
- Run `gh` commands standalone without shell piping; use `--json`, `--jq`, `--template`, and `--limit` instead.
- Before pushing, list commits ahead of the default branch and confirm all belong to the current task.
