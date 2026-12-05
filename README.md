# Hither

Hither lets an AI agent use your computer, even when the agent runs somewhere else. You approve the agent on that computer and choose what it can use.

## Try it

Send this to your agent:

> Read https://hither.dev/skill.md and help me connect my computer.

Open the link it gives you, run the setup command on your computer, and approve in the terminal. You don't need an account. The link expires in 10 minutes, and access lasts up to 24 hours. To keep a connection longer, link the agent to your account and choose **Allow** when the computer asks. [Keep access past 24 hours](https://hither.dev/docs/getting-started#keep-access-past-24-hours) has the steps.

The computer must stay awake and online. Setup installs what it needs on Mac, Linux and Windows. Windows support is experimental.

## What access means

- You choose what each agent can use: files, Terminal, your browser, and MCP servers already set up on the computer. Terminal runs in a sandbox unless you allow full access.
- Commands run as your user. The Hither service can read the requests and results it relays.
- Stop access from the setup page, the menu-bar icon or the dashboard, or run `hither revoke` to remove every agent. This blocks new work, but a command already sent may still finish.

## Read more

- [Guides](https://hither.dev/docs) for people and agents, also in [`skills/hither/references/`](skills/hither/references/getting-started.md).
- [AGENTS.md](AGENTS.md): domain invariants, safety guardrails and required checks for working on Hither.
- [Contributing](CONTRIBUTING.md): issue reports and local development checks.
- [Security](SECURITY.md): how to report a vulnerability privately.
