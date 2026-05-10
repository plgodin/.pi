#!/usr/bin/env bash

# Shared helpers for worktree-agents scripts. Source from executable scripts.

set -euo pipefail

wt_die() {
  echo "error: $*" >&2
  exit 1
}

wt_note() {
  echo "$*" >&2
}

wt_require_git_repo() {
  git rev-parse --git-dir >/dev/null 2>&1 || wt_die "not inside a git repository"
}

wt_repo_toplevel() {
  local p="${1:-.}"
  git -C "$p" rev-parse --show-toplevel 2>/dev/null || wt_die "not inside a git repository: $p"
}

wt_main_worktree() {
  local repo="$1"
  git -C "$repo" worktree list --porcelain | awk '/^worktree / { print substr($0, 10); exit }'
}

wt_default_root() {
  local repo="$1"
  local main parent base
  main="$(wt_main_worktree "$repo")"
  parent="$(dirname "$main")"
  base="$(basename "$main")"
  printf '%s/%s-worktrees\n' "$parent" "$base"
}

wt_abs_dir() {
  local dir="$1"
  mkdir -p "$dir"
  (cd "$dir" && pwd)
}

wt_sanitize_slug() {
  printf '%s' "$1" \
    | tr '[:upper:] ' '[:lower:]-' \
    | sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//; s/-+/-/g'
}

wt_branch_from_ref() {
  local ref="$1"
  case "$ref" in
    refs/heads/*) printf '%s\n' "${ref#refs/heads/}" ;;
    "") printf '%s\n' "(detached)" ;;
    *) printf '%s\n' "$ref" ;;
  esac
}

wt_current_branch() {
  local repo="$1"
  git -C "$repo" symbolic-ref --quiet --short HEAD 2>/dev/null || printf '%s\n' "(detached)"
}

wt_status_count() {
  local repo="$1"
  git -C "$repo" status --porcelain 2>/dev/null | wc -l | tr -d ' '
}

wt_is_clean() {
  local repo="$1"
  test -z "$(git -C "$repo" status --porcelain 2>/dev/null)"
}

wt_has_gh() {
  command -v gh >/dev/null 2>&1
}

wt_pr_summary() {
  local repo="$1"
  local branch="$2"
  if ! wt_has_gh || [ -z "$branch" ] || [ "$branch" = "(detached)" ]; then
    return 0
  fi
  (
    cd "$repo"
    gh pr view "$branch" \
      --json number,url,state,isDraft,title,baseRefName \
      --jq '"#\(.number) \(.state)" + (if .isDraft then " draft" else "" end) + " -> " + .baseRefName + " | " + .url + " | " + .title' \
      2>/dev/null || true
  )
}

wt_pr_state_line() {
  local repo="$1"
  local branch="$2"
  if ! wt_has_gh || [ -z "$branch" ] || [ "$branch" = "(detached)" ]; then
    return 0
  fi
  (
    cd "$repo"
    gh pr view "$branch" \
      --json state,mergedAt,url \
      --jq '.state + "\t" + (.mergedAt // "") + "\t" + .url' \
      2>/dev/null || true
  )
}

wt_base_ref_name() {
  local base="$1"
  case "$base" in
    */*) printf '%s\n' "${base#*/}" ;;
    *) printf '%s\n' "$base" ;;
  esac
}

wt_remote_from_base() {
  local base="$1"
  case "$base" in
    */*) printf '%s\n' "${base%%/*}" ;;
    *) printf '%s\n' "origin" ;;
  esac
}

wt_fetch_remote() {
  local repo="$1"
  local remote="$2"
  if git -C "$repo" remote get-url "$remote" >/dev/null 2>&1; then
    git -C "$repo" fetch --prune "$remote"
  else
    wt_note "remote '$remote' not found; skipping fetch"
  fi
}

wt_print_activation() {
  local path="$1"
  local branch="$2"
  cat <<EOF

ACTIVE_WORKTREE=$path
BRANCH=$branch

Agent instructions:
  Treat ACTIVE_WORKTREE as the edit root.
  Use absolute paths under ACTIVE_WORKTREE for read/edit/write.
  Use: git -C "$path" ...
  Do not edit the main checkout for this task.
EOF
}
