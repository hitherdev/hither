> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Connect your machine

For people who want an AI agent to work on their laptop, desktop or server.

## Add Hither to your AI app

Pick your app under **Connect an AI** on [the home page](https://hither.dev) (or open [all apps](https://hither.dev/connect-ai)) for one-click setup. Coding agents can add `https://hither.dev/mcp` themselves using [apps](apps.md). When sign-in opens, sign in to keep access, or choose **Continue without an account** to try it for 24 hours.

## Connect the machine

1. Ask your agent: "Connect my machine with Hither."
2. Open the link it gives you on the machine it should use. Chatting from your phone? It can email you the link.
3. Pick an access level or choose custom permissions: Files, Terminal, Browser (beta), MCP servers or Desktop (beta).
4. Choose **Open in Hither**. If you don't have Hither yet, the page shows how to install it: a disk image on Mac, one command on Windows and Linux.
5. Review the request in the helper window and approve only the access you want to give. Over SSH or without a desktop, use the terminal prompts.

On Mac, Hither goes in Applications, whether you use the disk image or the Terminal command. On Windows and Linux it's in the Start or applications menu. It needs no Node or other runtime. Installing again over an older Hither updates it and keeps your agents connected. `hither pair CODE` connects from a terminal with the code from the page.

On a Linux desktop using X11, the window, tray and desktop Stop control need `libxkbcommon-x11-0` and `libxcb-xkb1` (on Debian and Ubuntu: `sudo apt install libxkbcommon-x11-0 libxcb-xkb1`). Without them the helper still runs, but desktop control stays off because Hither can't show its Stop control.

The page tells you when you're connected. Agents name themselves, so approve only a request you just asked for. [What you're approving](security.md).

One helper on the machine serves every agent you connect. For another machine, ask again and approve there. Your machine doesn't have to stay awake. Agents can queue work while it's shut or offline, and it runs when it comes back ([how it works](how-it-works.md#when-the-machine-is-offline)).

## Servers and CI runners

Hither works on staging servers, production boxes and CI runners too. Open the setup link on your laptop, copy the setup command, run it over SSH on the server, and approve in that SSH session.

## Keep access

With an account, access lasts until you remove it. Without one:

1. Your agent can link itself to your account. Ask it, and it gives you a sign-in link. Open it and confirm.
2. Ask the agent to keep its access. Your machine asks you; choose **Allow**.

You can also keep a connection from **Needs attention** → **Allow lasting access** in the Hither window, or with `hither extend CONNECTION_ID` on the machine (run `hither extend` to list connection IDs).

## Manage access

The [dashboard](https://hither.dev/dashboard?pane=devices) shows every machine and agent on your account. Choose **Add a computer** to bring one in. The dashboard can lower an agent's access, or restore it up to what you approved on the machine; anything more is approved on the machine.

When you add a computer, or approve a setup link from an agent signed in to your account on a machine that doesn't have account sharing on yet (never a guest or temporary link), the machine also asks what your account may give other agents without another visit. From a setup link it offers no more than the access you just approved. Say yes only to what you'd share. When an app you sign in to with that account asks for Hither, its Connect screen then lists that machine; check it and choose the same or less. If the app already signed in to Hither, choose **Choose machines at next sign-in** for it in the dashboard, then reconnect it to see the Connect screen again; its current access stays. To see, lower or stop this later, run `hither sharing`, `hither sharing change` or `hither sharing stop` on the machine. Stopping ends every connection made this way; agents you approved on the machine keep theirs.

## Stop access

**Remove access…** for that agent in the Hither window stops one agent. `hither revoke` on the machine stops all of them. [More ways to stop access](security.md#stop-access).

## Updates

The helper updates itself once it's idle, after running work finishes.
