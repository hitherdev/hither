> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Approve and stop access

For people deciding whether to let an agent use their machine, and how to stop it.

## Before you approve

Opening a setup link or signing in grants nothing. Access starts when you approve on the machine. Check three things first:

- You just asked for this. Agents name themselves, and Hither can't verify the name.
- The permissions fit the task. Turn off the rest.
- How long it lasts. Temporary access ends within 24 hours; a lasting connection runs until you remove it.

Until access ends, the agent works as your user on that machine, within the permissions you chose. The installer verifies each helper download against its published SHA-256 checksum.

## What each permission allows

| Permission | Lets the agent | Limits |
| --- | --- | --- |
| Files | Read, search, write and edit files | Reading and changing can each be off, limited to allowed folders, or everywhere |
| Terminal | Run commands and keep sessions open | Sandboxed unless you choose full access |
| Browser (beta) | Use a separate browser that Hither runs, with any sign-ins you [copied into it](browser-sessions.md) | Never touches your everyday browser |
| Desktop (beta) | See the screen and use any app. Its own cursor shows you what it's doing, and yours stays free. | Off unless you say yes on the machine. Lasting connections only. |
| MCP servers | Use MCP servers you set up for Claude Code, Claude, Codex, Cursor or Windsurf | Off unless you say yes on the machine. Lasting connections only. |

With full Terminal on, an agent can read and change files through commands even when Files is off. Sandboxed Terminal follows your Files rules, with the exceptions [below](#the-terminal-sandbox). Choose Terminal with that in mind.

The Terminal sandbox doesn't apply to Desktop or MCP servers. They act with your full user access, so turn them on only for agents you trust.

## Connect agents without a visit

Adding a machine to your account asks, one item at a time, what the account may give other agents from the Connect screen. Nothing is shared unless you say yes, and MCP access is a choice of servers. On the Connect screen you choose the same or less. Neither the Connect screen nor the dashboard can go past what you approved on the machine, folder rules included: the dashboard may allow fewer folders or block more, never allow a folder outside the approved ones or lift an approved block. The helper rechecks every call against its own record of what you approved there. A shared MCP server whose configuration changes (another key, account header or URL query) pauses for those connections until you share it again with `hither sharing change`.

Anyone signed in to the account can then connect agents within that limit. Keep it as small as the work needs. `hither sharing change` lowers it, which narrows those connections at once; raising it never widens a connection that already exists. `hither sharing stop` ends every connection made this way. Other Hither accounts always need setup at the machine.

## The Terminal sandbox

By default, commands run in an OS-level sandbox (Seatbelt on macOS, bubblewrap on Linux). Inside your home folder they read and change files only where Files allows, plus the temp folder, and can reach the internet. So that commands can run, system paths outside your home folder stay readable, and so do your home folder's dot-folders, except the blocked ones below. Commands can't modify shell startup files or reach your local network.

Whatever you allow, file tools and sandboxed commands never open `.env` files, SSH keys, cloud and Git credentials, macOS/Linux browser data, Claude/Codex credential folders or Hither's own files. Templates named `.env.example`, `.env.sample`, `.env.template` or `.env.dist` stay readable. On Linux, sandboxed commands may still read `.env` files deep in your home folder outside the folder they run in. On Windows, browser data is not default-blocked yet. Secrets stored elsewhere may still be readable. When the sandbox blocks something, the agent sees what was refused and should tell you.

Full access lifts those limits for one lasting connection. The machine asks you separately, and the answer defaults to No. You can turn it off later in the dashboard; turning it on again past what you approved needs the machine. Windows has no sandbox yet, so there it asks whether to allow Terminal at all.

## Privacy

Hither can't see your prompts or conversation with the agent. Analytics record which tool ran, outcome, duration, known error codes, platform and connection milestones, never commands, file names, arguments or contents.

Calls are encrypted in transit, but not end to end: Hither's service relays each call, so it can read the call and its result as they pass through. Queued work and file transfers wait on the service until finished or expired (job results stay 1 hour, or 24 hours for queued commands; staged transfers stay up to 1 hour). They rely on Cloudflare storage encryption at rest and expire automatically.

That leaves us little to go on when something breaks. If you report a bug or send feedback, tell us what you were trying to do.

## Stop access

| To stop | Do this |
| --- | --- |
| One connection | **Disconnect** on its setup page (or **Cancel request** while pending) |
| One agent on this machine | **Remove access…** for that agent in the Hither window |
| An agent on every machine | **Disconnect agent** in the [dashboard](https://hither.dev/dashboard?pane=agents). **Disconnect from this computer** there ends one machine's access. |
| Agents your account connected without a visit | `hither sharing stop` on the machine |
| Every agent on this machine | `hither revoke` on the machine |
| One running command | **Stop command** under **Running commands** in the Hither window, or `hither sessions kill ID` |

Stopping blocks new work at once. It can't undo work already done, and a command already running may still finish. Closing the setup page stops nothing.
