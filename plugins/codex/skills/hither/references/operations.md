> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Use the machine

For agents with an active connection. `tools/list` has every input. This page covers what the tool descriptions leave out.

## Files

- `files_read` `read` returns a whole text file up to 1 MB. Page larger ones with `offset` and `limit`, or `tail: true`.
- Images up to 1 MB come back as images, and PDFs up to 4 MB as a document plus its text. Excel, Word and PowerPoint files up to 20 MB come back as text, which isn't the file. To change one, read it with `encoding: "base64"` and write base64 back, or use a script in `terminal`.
- Other binary files return `binary: true` and no text. `encoding: "base64"` gets the exact bytes up to 1 MB. Anything larger goes through [transfer](#transfer-files).
- `files_write` `write` replaces the whole file. `edit` applies its replacements in order and writes nothing if one fails. Pass `expectedMtime` to refuse if someone changed the file since you read it.
- Write a file back only after a read whose `status` is `complete`. Writing back a partial read deletes the rest.
- `read` on a folder returns its `entries`, one page at a time like `list`.
- `list` with `glob` (`*.py`, `src/*.ts`, `**/*.pdf`) returns only entries whose path relative to `path` matches. It searches as deep as the pattern reaches (up to 20 levels for `**`); pages and `limit` count matches only.

`list` and `search` results carry `status`:

| `status`    | Do                                             |
| ----------- | ---------------------------------------------- |
| `complete`  | Done. An empty result means nothing matched.   |
| `partial`   | Call again with `cursor`.                      |
| `truncated` | Raise `limit` or `maxBytes`, or narrow `path`. |
| `timed_out` | Call again with `cursor`, or narrow `path`.    |

`skipped` names files that couldn't be read. Keep it across pages and report it.

## Run a command

1. `terminal` `exec` with `command`. A quick command returns `exitCode`, `stdout` and `stderr`.
2. A slow one returns `status: "running"` and a `sessionId`. Call `terminal` `read` with that `sessionId` and the last `cursor` until `status` is `completed`, or `killed` if it was stopped or ended by a signal. `read` returns buffered output at once and otherwise waits up to `waitMs` (default 15 s) for output, a prompt or exit, so call it again right away. The `sessionId` names its machine, so `read`, `write` and `kill` need no `deviceId`.
3. `more: true` means output past this page is already buffered: `read` from `cursor` until `more` is `false`, even after `status` is `completed`. `bytesDropped` counts output the machine discarded; it keeps the newest 1 MB.
4. To type into it, `write` with `input` exactly as typed, ending in a newline to submit. `waitingForInput: true` means it's showing a prompt.
5. `terminal` `kill` stops it.

Sessions are pipes, not a terminal, so start REPLs in interactive mode (`node -i`, `python3 -i`). A background job (`cmd &`) dies when its shell exits, so end the command with `wait`. A finished session stays readable for 5 minutes. For a long command you won't watch, use `jobs` `queue` instead; its result stays 24 hours. Each connection runs up to 8 sessions.

A sandbox refusal sets `sandbox.blocked: true`, and `stderr` says what was blocked. Tell the person and drop that approach. `helper_upgrade_required` means the helper is out of date; it updates itself when idle, or the person runs setup again.

## Transfer files

For files over 1 MB.

Download:

1. `transfer` `download` with `path`. It returns `downloadUrl` when the file is ready, or a `transferId` to check with `transfer` `status`. A `transferId` names its machine, so later `status` and `cancel` calls need no `deviceId`.
2. Fetch `downloadUrl` yourself, or give it to the person. It lasts 5 minutes.

Upload:

1. `transfer` `upload` with the exact byte `size` and the destination file `path`. When the machine is online it checks the path and free space first; `pathChecked: false` means it was offline and checks when the file arrives.
2. PUT each `partSize` slice to `uploadUrl`, adding a `partNumber` query parameter from 1. Send `Content-Length`. An empty file is one empty part.
3. POST `completeUrl`. The file is then written to `path` by itself, at once or when the machine is next online.

   Retry a part PUT or `completeUrl` up to 3 times after a network error or 5xx, for example with `curl --retry 3 --retry-all-errors`. Repeating a part replaces it.

4. `transfer` `status` until `completed`.

Transfers wait for the machine on their own, so don't put them in `jobs` `queue`. A machine works on 4 at a time; `status: "queued"` comes with `queuePosition` and `waitingFor` (`computer_offline` or `transfer_slot`). Each machine holds up to 16 unfinished transfers. A file can be up to 10 GiB with an account, 1 GiB without.

## Use the browser (beta)

The common steps have their own actions:

1. `navigate` with `url`, or with `direction` `back`, `forward` or `reload`.
2. `snapshot` lists the page's elements, each with a `ref`.
3. `click` or `fill` (with `value`) an element by `ref`. Take a new snapshot after the page changes; old refs stop working.
4. `screenshot` captures the page, or one element by `ref`. `fullPage` captures the whole page, and `format` picks `png`, `jpeg` or `webp`.

For anything else, use `call`: `name: "tools/list"` lists the browser's tools, `name: "tools/describe"` with `arguments: {"name": "<tool>"}` gives one tool's full input, and a tool's `name` with `arguments` calls it. These actions are MCP only; REST has `browser.call`.

Leave out `profile` to use the browser the person chose: their copy of sign-ins, or a blank browser. The browser is a visible window the person can watch. One agent uses a profile at a time; call `release` when you finish. If a site needs a sign-in the browser lacks, ask the person to choose **Pause AI & take over** (or **Sign-ins** → **Sign in yourself** when idle) in Hither, sign in, then **Return control** ([browser sign-ins](browser-sessions.md#watch-take-over-and-hand-back)). The first browser call on a machine may download Chromium and return a `jobId`; call `jobs` `wait` with it.

## Use the desktop (beta)

`snapshot` lists an app's elements, each with a `ref`; pass `app` or `windowId` to narrow it, and `interactiveOnly` or `compact` to shorten it. Take one before clicking or typing, and act on what it returns.

- `click` or `type` (with `text`) an element by `ref`.
- `press` sends a key `combo` such as `return` or `cmd+c`, to an `app` or `windowId` if given.
- `screenshot` captures the screen, an `app`, a `screen` index or a `windowId`.
- `launch` opens an `app` by name.

For anything else, use `call` with `tools/list`, `tools/describe`, then a tool's `name` and `arguments`, as on the browser. These actions are MCP only; REST has `desktop.call`.

`desktop_accessibility_required` or `desktop_screen_recording_required` means the person must allow Hither in macOS System Settings. Give them the error's instruction and wait until they say it's done. `desktop_graphical_session_required` means the machine has no desktop session.

One agent controls the desktop at a time, and the machine shows who with a Stop button. `desktop_busy` means another agent is using it; retry later. `desktop_paused` means the person pressed Stop: only they can resume, from the Hither window or with `hither desktop resume`, so ask them and wait. `desktop_stopped` means control ended while your action ran: its effect is unknown, so take a fresh snapshot before acting again. `desktop_indicator_unavailable` means Hither can't show its Stop control on that machine, so desktop control stays off.

## Use the machine's MCP servers

`local_mcp` `servers` lists the MCP servers set up on the machine for Claude, Codex, Cursor or Windsurf. Then `tools` with `server`, and `call` with `server`, `tool` and `arguments`. A server ID you already know works directly, without listing first. You need `mcp` in your permissions; ask for it in `devices` `connect`.

Only the person at the machine decides which servers you can use, in the Hither window or with `hither mcp`. Servers switched off in their own app are left out. A company endpoint outside the machine, such as `https://mcp.example.internal`, stays unavailable until the person allows it there.

- `mcp_server_off` means the person turned it off in Hither. `mcp_server_disabled_in_source` means it is switched off in the app that set it up.
- `mcp_server_needs_local_selection` means the person must allow that company endpoint on the machine, or allow it again after its sign-in changed.
- `mcp_server_command_missing` means the server's program isn't installed on the machine. `mcp_server_project_scoped`, `mcp_server_unsupported` and `mcp_server_malformed` mean Hither can't run that definition.

Ask the person; don't retry until they say it's done.

## Wait for a job

1. `jobs` `wait` with `jobId`. It returns the call's result, or how it ended: `failed`, `cancelled`, `expired` or `outcome_unknown`.
2. `waiting_on_person` means a macOS privacy prompt may be open for `path`. Ask the person to answer it, then wait again.
3. If your app drops the call, wait again with the same `jobId`. `jobs` `list` shows your recent jobs if you lost it.

## Queue work for later

1. `jobs` `queue` with `tool` and `args` (any tool but `transfer`, which waits by itself), for example `{"action": "queue", "tool": "files_read", "args": {"action": "read", "path": "~/notes.txt"}}`. It waits 30 minutes by default. For longer, pass `waitUntil` as `"3 hours"`, `"3:30pm"` with a `timeZone`, or an ISO time, up to 12 hours.
2. Tell the person the work is waiting.
3. [Wait for the job](#wait-for-a-job). `jobs` `cancel` stops it if it hasn't gone out.

A queued command runs until it finishes. The deadline only limits how long it waits to start. When it ends:

| Error | Meaning |
| --- | --- |
| `terminal_killed` | Someone killed it. |
| `terminal_lost` | The helper restarted mid-command. Check what changed before running it again. |
| `terminal_not_delivered` | It never started. Queue it again if still needed. |
| `job_result_too_large` | It may have run, but the result wasn't kept. |

## Resolve an uncertain outcome

For a change, call `jobs` `resolve` with `deviceId` and `requestId`. It never runs anything.

The helper keeps no recovery copy for read-only calls such as file reads, browser snapshots and desktop screenshots returned directly. A screenshot saved to a file counts as a change. If the result of a read is lost, follow its `next` hint and tell the person what you couldn’t confirm.

| `state` | Do |
| --- | --- |
| `finished` | Use `reply`. |
| `running` | Resolve again later. |
| `refused_expired` | It never started. Send it again if still needed. |
| `unknown` | Check `jobs` `history` and what the call would have changed, then tell the person what you couldn't confirm. |
