> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# How Hither works

Your AI agent already knows how to call tools. Hither changes where they run: on your laptop, a desktop, a CI runner, or a staging or production server, instead of wherever the agent lives.

## The pieces

| Word | Meaning |
| --- | --- |
| Machine | Where the work runs. |
| Helper | The app on the machine. It runs each call as that machine's user and connects out to Hither, so it needs no VPN, port forwarding or public IP. One helper serves every agent connected to it. |
| Agent | The AI using the machine: Claude, ChatGPT, Gemini, Claude Code, Codex, Cursor, Poke or any MCP client. |
| Connection | One agent joined to one machine, approved on that machine. It holds that agent's permissions there. |
| Permission | Files, Terminal, Browser (beta), Desktop (beta) or MCP servers. Each can be switched off or narrowed. |

## Temporary and lasting

|  | Temporary | Lasting |
| --- | --- | --- |
| Who gets it | Any agent | An agent signed in to an account |
| Ends | Within 24 hours | When someone removes it |
| Terminal | Sandboxed. None on Windows. | Sandboxed, or full access if the person says yes on the machine (no sandbox on Windows) |
| Desktop (beta), MCP servers | No | If the person says yes on the machine |

An agent without an account can be moved into one with a claim link. After that the machine's owner can make a temporary connection last.

## Life of a connection

1. The agent asks for a machine and gets a setup link.
2. The person opens it on that machine, chooses permissions, runs the setup command and approves. Setup installs the helper if it isn't there yet.
3. Each call goes from the agent to Hither to the helper. Both Hither and the helper check the permission before anything runs.
4. The connection ends when someone cancels, denies or removes it, or it expires. New calls are refused. A command already running may still finish.

## When the machine is offline

Work can wait for it. Say your laptop is shut at home and you forgot a presentation for class or need a tax return. Your agent queues the request, someone opens the lid, and the agent sends a download link to your phone. A CI runner or scheduled job works the same way: queued work runs when it wakes.

## Integrating Hither

Building an agent or platform on Hither? Email hello@hither.dev.

## Time limits

| What | Lasts |
| --- | --- |
| Setup link | 10 minutes |
| Temporary access | Up to 24 hours |
| Agent without an account | 5 machines at a time |
| Agent without an account, over time | 20 new connections per UTC day. Removed after 7 days with no live connection. |
| Claim link | 10 minutes |
| Asking again to keep access | 10 minutes after the owner's last answer |
| Making a connection last | While it's active, or up to 12 hours after it expired |
| A call before it becomes a job | 5 seconds, 15 for reading a file |
| Queued work | Up to 12 hours (30 minutes by default). Results stay an hour; a queued command's stay 24 hours. |
| Pushing an upload, or a ready download | 1 hour |
| Download link | 5 minutes |
| Queued transfer | Up to 12 hours from its start |
| Transfer with no progress from the machine | 10 minutes, then a download fails and an upload waits to be delivered again |
| Finished transfer | Readable for 1 hour |
| Wakeup events retained for polling or delivery | 24 hours or 1,000 events per agent, whichever comes first |
| Wakeup webhook subscription | 15 minutes by default, up to 60 minutes (refresh before expiry; max 10 active per account agent) |

Wakeup events (`job.settled`, `transfer.settled`, `connection.changed`) are available over MCP via `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`.
