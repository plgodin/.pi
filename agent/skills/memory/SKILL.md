---
name: memory
description: Full reference for Pi persistent memory backed by QMD. Use when implementing, debugging, or performing complex memory maintenance beyond normal memory_search and memory_append_daily tool usage.
---

# Pi Memory Reference

Persistent memory lives in `/Users/plgodin/Documents/pi-memory` and is indexed by QMD collection `pi-memory`.

## Daily Context

`daily-context.md` has this shape:

```md
# Daily Context
Date: YYYY-MM-DD

## Completed Work

## Key Decisions

## Notes
```

Daily entries are append-only and use:

```md
(project): Entry text between fifteen and twenty-five words, capturing one durable fact, decision, or completed outcome.
```

Use the `memory_append_daily` tool for normal daily entries. Do not directly edit `daily-context.md`.

## Durable Memory Files

Use durable memory files for project decisions, user preferences, stable facts, and useful context. Suggested locations:

- `projects/<project>.md`
- `topics/<topic>.md`
- `preferences.md`
- `misc.md`

Keep files under roughly 150 lines. Reorganize or split when needed.

## Memory Tools

- `memory_search`: default retrieval tool; wraps `qmd query -c pi-memory --json`.
- `memory_get`: retrieve a memory document by QMD path or `#docid`.
- `memory_append_daily`: append Completed Work, Key Decisions, or Notes entry.
- `memory_finalize_daily_update`: final reset/archive step for `/memory-update`.

## Useful QMD Commands

```sh
qmd query "natural language query" -c pi-memory --json -n 10
qmd search "keyword query" -c pi-memory --json -n 10
qmd get "qmd://pi-memory/path.md" --full
qmd ls pi-memory
qmd update
qmd embed
qmd status
```

Prefer `qmd query` for quality. Use direct `qmd` commands for debugging or advanced operations that memory tools do not cover. Avoid refreshing or embedding mid-conversation unless specifically needed.
