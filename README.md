# Hither

Hither lets an AI agent use a machine you approve, even when the agent runs somewhere else. You approve each agent on that machine and choose what it can use.

## Try it

1. Open [hither.dev](https://hither.dev) and pick your AI app under **Connect an AI** (Claude, ChatGPT, Gemini, Claude Code, Codex, Cursor, VS Code and others). Coding agents can also install Hither themselves from `https://hither.dev/skill.md`.
2. Sign in, or choose **Continue without an account** to try it for 24 hours.
3. Ask the agent to connect your machine. Open the link it gives you on that machine, install the helper if it isn't there yet, and approve in the Hither window (or in the terminal over SSH).

Setup links expire in 10 minutes. Without an account, access lasts up to 24 hours; to keep a connection longer, link the agent to your account and allow lasting access on the machine ([Keep access](https://hither.dev/docs#keep-access)).

Setup works on macOS, Linux and Windows. Your machine doesn't have to stay awake: agents can queue work while it's offline, and it runs when it comes back.

## What access means

- You choose what each agent can use: Files, Terminal, a separate Hither browser, MCP servers already set up on the machine, and Desktop (beta). Terminal runs in a sandbox on macOS and Linux unless you approve full access.
- Calls run as your user. The Hither service can read the requests and results it relays.
- Stop access from the setup page, the Hither window or the dashboard, or run `hither revoke` on the machine to remove every agent. This blocks new work, though a command already running may still finish.

## Read more

- [Guides](https://hither.dev/docs) for people and agents, also in [`skills/hither/references/`](skills/hither/references/getting-started.md).
- [AGENTS.md](AGENTS.md): domain invariants, safety guardrails and required checks for working on Hither.
- [Contributing](CONTRIBUTING.md): issue reports and local development checks.
- [Security](SECURITY.md): how to report a vulnerability privately.
