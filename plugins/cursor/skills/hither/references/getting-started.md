> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Connect your machine

For people who want an AI agent to work on their laptop, desktop or server.

## Add Hither to your AI app

Add `https://hither.dev/mcp` to your app as an MCP server. Coding agents can usually do this themselves. In a chat app, use the one-click setup for your app on [the home page](https://hither.dev), or follow [apps](apps.md) for Claude, ChatGPT, Gemini, Claude Code, Codex, Cursor, Poke and others. When the app asks, sign in, or choose **Continue without an account** to try it for 24 hours.

## Connect the machine

1. Ask your agent: "Connect my machine with Hither."
2. Open the link it gives you on the machine it should use. Chatting from your phone? It can email you the link.
3. Choose what the agent can use: Files, Terminal, Browser (beta), Desktop (beta) or MCP servers.
4. Run the setup command the page shows, and approve in the terminal.

The command installs the helper, a menu bar or tray icon, and a private runtime if the machine doesn't already have one. If Hither is already installed, `hither pair CODE` with the code from the page skips the install.

The page tells you when you're connected. Agents name themselves, so approve only a request you just asked for. [What you're approving](security.md).

One helper on the machine serves every agent you connect. For another machine, ask again and approve there. Your machine doesn't have to stay awake. Agents can queue work while it's shut or offline, and it runs when it comes back ([how it works](how-it-works.md#when-the-machine-is-offline)).

## Servers and CI runners

Hither works on staging servers, production boxes and CI runners too. Open the setup link on your laptop, copy the setup command, run it over SSH on the server, and approve in that SSH session.

## Keep access

With an account, access lasts until you remove it. Without one:

1. Your agent can link itself to your account. Ask it, and it gives you a sign-in link. Open it and confirm.
2. Ask the agent to keep its access. Your machine asks you; choose **Allow**.

You can also keep a connection from the Hither icon in your menu bar or tray, or with `hither extend` on the machine.

## Manage access

The [dashboard](https://hither.dev/dashboard?pane=devices) shows every machine and agent on your account. Choose **Add a computer** to bring one in.

## Stop access

**Remove** in the Hither icon's menu stops one agent. `hither revoke` on the machine stops all of them. [More ways to stop access](security.md#stop-access).

## Updates

The helper updates itself once it's idle, after running work finishes.
