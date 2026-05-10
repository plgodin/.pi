---
name: worktree-agents
description: Manage Pi coding-agent work across short-lived git worktrees. Use when creating isolated task worktrees, coordinating parallel teammates, letting the main Pi session operate in a sibling worktree, finishing branches, opening PRs, or cleaning merged/stale worktrees.
---

# Worktree Agents

Use this skill when the user wants Pi agents to work in parallel or when the current Pi session should do implementation work in a git worktree instead of the main checkout.

This workflow intentionally uses:

- **git worktrees as the only source of truth**
- **agent-owned task branches**
- **draft PRs against `main` by default**
- **no git hooks**
- **no centralized tracking database**

The helper scripts are in `scripts/` relative to this skill.

## Core rules

1. Create one worktree per task. Do not reuse worktrees for unrelated work.
2. Default base is fresh `origin/main`.
3. Keep the worktree until the PR is merged, closed, or intentionally abandoned.
4. Rebase onto latest `origin/main` before pushing/opening a PR.
5. Agents may force-push only their own `pi/...` task branch, using `--force-with-lease`.
6. The main checkout should remain clean when an active sibling worktree is being edited.
7. Never edit the main checkout while in active-worktree mode.

## Create a worktree

From anywhere inside the repo:

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-new <slug>
```

Example:

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-new lender-report-fixes
```

The script creates:

- path: `../<repo>-worktrees/<slug>` relative to the primary worktree's parent
- branch: `pi/YYYYMMDD-<slug>`
- base: `origin/main` unless overridden

Useful options:

```bash
wt-new <slug> --base origin/main --root /custom/worktrees/root --branch pi/custom-branch
```

After creation, copy the printed `ACTIVE_WORKTREE=...` value into your working assumptions.

## Main Pi session working in a sibling worktree

If the main Pi instance was launched from the main checkout, it can still do work in a sibling worktree. Treat the sibling path as the active edit root.

Set a mental/session variable:

```bash
ACTIVE_WORKTREE=/absolute/path/to/worktree
```

Then:

- use absolute paths for `read`, `edit`, and `write`
- use `git -C "$ACTIVE_WORKTREE" ...` for git and shell commands
- avoid relative paths, because they still resolve against Pi's launch cwd
- before each edit/write, verify the target path starts with `$ACTIVE_WORKTREE/`

Good:

```bash
git -C "$ACTIVE_WORKTREE" status --short
```

Good file target:

```txt
/absolute/path/to/worktree/src/example.ts
```

Bad file target while active-worktree mode is enabled:

```txt
/absolute/path/to/main-checkout/src/example.ts
```

Before finishing, verify the main checkout stayed clean:

```bash
git -C /path/to/main-checkout status --short
git -C "$ACTIVE_WORKTREE" status --short
```

## Teammate agents

For teammates, spawn them directly inside their assigned worktree. This is safer than path-scoping every tool call.

Use instructions like:

```txt
Work only inside /absolute/path/to/worktree.
You are on branch pi/YYYYMMDD-task.
Do not modify the main checkout.
Commit coherent changes locally.
Run relevant checks.
When done, summarize status and whether the branch is ready for PR.
```

When delegating multiple tasks, create one worktree per teammate and set each teammate's `cwd` to its worktree.

## Inspect worktrees and branches

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-list
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-info /absolute/path/to/worktree
```

These infer state from `git worktree`, current branch, local status, `origin/main`, and `gh pr view` when GitHub CLI is available.

## Finish a task branch

First ensure the worktree changes are committed. Then run relevant project checks. You can either run checks manually or via `wt-finish --checks`.

Typical PR submission:

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-finish "$ACTIVE_WORKTREE" \
  --checks "npm run lint && npm run typecheck" \
  --pr \
  --draft
```

What `wt-finish` does:

1. verifies the worktree is clean
2. fetches `origin`
3. rebases the branch on `origin/main`
4. runs optional checks
5. pushes the branch, using `--force-with-lease` only when the remote branch already exists
6. creates or reports the associated PR if `--pr` is provided

Useful options:

```bash
wt-finish [path] --base origin/main --checks auto --pr --draft
wt-finish [path] --no-rebase --no-push
wt-finish [path] --title "PR title" --body-file /tmp/body.md --pr
```

Use `--checks auto` to run `npm run check` if available, else `npm run lint && npm run typecheck` if both scripts exist, else `npm test` if available.

## Cleanup

Dry-run cleanup candidates:

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-clean
```

Actually remove safe candidates:

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-clean --apply --delete-branches
```

Cleanup only removes clean worktrees. By default, candidates are:

- worktree HEAD is already merged into `origin/main`, or
- GitHub PR for the branch is merged

Additional options:

```bash
wt-clean --include-closed          # also remove clean branches whose PR was closed unmerged
wt-clean --stale-days 30           # also show clean worktrees with old latest commits
wt-clean --root /custom/root       # restrict cleanup to a custom worktree root
```

If a worktree is dirty or has unpushed/unsubmitted work, do not remove it unless the user explicitly approves and a backup/patch is created first.

## Recommended branch and PR policy

- Branch prefix: `pi/`
- Branch shape: `pi/YYYYMMDD-<slug>`
- PR base: `main`
- Draft PR by default for agent-created work
- PR body should include summary, checks run, risks, and follow-ups

## Quick recipes

### Main instance creates and works in a worktree

```bash
WT=$(/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-new my-task --print-path)
export ACTIVE_WORKTREE="$WT"
git -C "$ACTIVE_WORKTREE" status --short
```

Then use absolute paths under `$ACTIVE_WORKTREE` for all edits.

### Create a teammate worktree

```bash
/Users/plgodin/.pi/agent/skills/worktree-agents/scripts/wt-new teammate-task
```

Spawn the teammate with `cwd` equal to the printed worktree path.

### Recreate a deleted local worktree for an existing branch

If the branch still exists locally or remotely:

```bash
git fetch origin
git worktree add ../jurihub-worktrees/task-name pi/YYYYMMDD-task-name
# or
git worktree add ../jurihub-worktrees/task-name origin/pi/YYYYMMDD-task-name -b pi/YYYYMMDD-task-name
```
