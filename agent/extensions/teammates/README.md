# Pi Teammates Extension

A user-wide Pi extension that adds persistent teammate sessions in iTerm2 panes.

## Install location

This extension is installed globally at:

- `~/.pi/agent/extensions/teammates/`

## Requirements

- macOS
- iTerm2
- Pi running inside an iTerm2 session

## Behavior

- The current Pi session acts as the **lead**.
- The lead can spawn persistent **teammate** Pi sessions.
- Teammates open in iTerm2 split panes in the **same window and tab as the lead**.
- Pane placement targets the lead's exact iTerm session ID, so it does not depend on the active window or active tab.
- The lead stays in its original pane.
- The first teammate is created by splitting the lead pane vertically.
- Additional teammates are created by splitting the teammate stack horizontally.
- Messaging is asynchronous and delivered as Pi custom messages rather than synthetic user messages:
  - the custom message type is the sender name for teammates, or `team_lead` for the lead
  - the custom message content is just the raw message body
  - idle recipients get a new turn immediately
  - busy recipients get a steering message
- Teammates are vanilla and share a common teammate system prompt.

## Lead tools

- `spawn_teammate`
- `send_message`
- `status`
- `shutdown_teammate`
- `cleanup_team`

## Teammate tools

- `send_message`
- `shutdown`

## Notes

- Teammates do **not** inherit the lead's current tool selection.
- Teammates start in the lead's current working directory by default when `spawn_teammate` omits `cwd`.
- `spawn_teammate` can specify `cwd` to override the working directory; relative paths are resolved from the lead's current directory.
- Teammates use the lead's current provider/model by default when `spawn_teammate` omits `model`.
- Bare model overrides reuse the lead's current provider; use `provider/model` if you want a different provider explicitly.
- Placeholder override values such as `default`, `inherit`, `current`, `lead`, or `same` are treated as “inherit the lead model” rather than passed to `pi --model`.
- There is no shared task list or formal role system.
- Runtime state is stored under `~/.pi/agent/teammates-runtime/` and removed by `cleanup_team`.
- If you reload Pi while a team is active, the lead will attempt to reattach to the existing runtime for the current iTerm session.

## Reload

After editing the extension, run:

- `/reload`

or use Pi's runtime reload flow.
