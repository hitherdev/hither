> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Add Hither to your AI app

For AI agents setting up Hither themselves, and people adding Hither to an AI app.

In chat apps and editors, pick your app under **Connect an AI** on [the home page](https://hither.dev) (or open [all apps](https://hither.dev/connect-ai)) for one-click setup. Coding agents with shell or config access should add `https://hither.dev/mcp` themselves using the section for their app below, then ask the person to sign in (or choose **Continue without an account**). If an agent cannot install MCP itself, send the person to `https://hither.dev` instead of walking them through manual setup.

Hither uses Streamable HTTP with OAuth discovery; no token goes in the config. After sign-in, ask the agent to connect your machine and [approve it there](security.md). Add the server once; a CLI command and a plugin each create an entry.

Agents installing it themselves: check for an existing `hither` entry first, and merge into a config file instead of replacing it. Run the `add` or `set` command yourself. Commands that sign in (`login`, `auth`, and `add` in Codex and Hermes) wait for the person in a browser, so give them that step instead of blocking on it.

| App | Kind | Add it with | Sign in with |
| --- | --- | --- | --- |
| [Claude](#claude) | Chat | Prefilled connector link | The app |
| [ChatGPT](#chatgpt) | Chat | Plugin settings | The app |
| [Gemini](#gemini) | Chat | Connector settings, where offered | The app |
| [Poke](#poke) | Chat | Prefilled integration | The app |
| [Grok Bot](#grok-bot) | Chat | Setup message or custom connector settings | The app |
| [Muse](#muse) | Chat | Setup message | The app, if offered |
| [Instinct](#instinct) | Chat | Connector settings | The app |
| [Grok](#grok) | Chat | Custom connector settings | The app |
| [Claude Code](#claude-code) | Coding agent | `claude mcp add` or plugin | `/mcp` or `claude mcp login` |
| [Codex](#codex) | Coding agent | `codex mcp add` or plugin | Started by `add`, or `codex mcp login` |
| [Antigravity](#antigravity) | Coding agent | `agy mcp add` | Manage MCP Servers or `/plugin` |
| [OpenCode](#opencode) | Coding agent | `opencode mcp add` | `opencode mcp auth` |
| [Hermes](#hermes) | Coding agent | `hermes mcp add` or `~/.hermes/config.yaml` | First connection, or `hermes mcp login` |
| [OpenClaw](#openclaw) | Coding agent | `openclaw mcp set` | `openclaw mcp login` |
| [Pi](#pi) | Coding agent | `pi mcp add` | `pi mcp login` |
| [Cursor](#cursor) | Editor | One-click install or `.cursor/mcp.json` | MCP settings |
| [VS Code and Copilot](#vscode-copilot) | Editor | One-click install or `.vscode/mcp.json` | MCP controls |
| [Other MCP clients](#generic-mcp) | Any | Remote HTTP server | OAuth discovery |

## Starter prompts

In a chat app:

> Use Hither to connect my machine. Give me the approval link and wait until it is online before working on it.

In a coding agent, which can run the setup itself:

> Set up Hither for this agent using https://hither.dev/skill.md. Install the MCP server yourself, ask me to sign in when needed, and give me the approval link for my machine. Wait for it to be online before working on it.

## Claude

Open [Claude setup](https://hither.dev/connect-ai?app=Claude) to launch Claude's prefilled custom connector form, or open [Claude connectors](https://claude.ai/customize/connectors), choose **Add**, **Custom**, **Web**, enter `https://hither.dev/mcp` and sign in. Workspace administrators may control custom connectors. [Source](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

## ChatGPT

In [ChatGPT Plugins](https://chatgpt.com/plugins), select the plus button, then **Add custom MCP server**. Enter `https://hither.dev/mcp`, choose OAuth and sign in. Older interfaces use **Settings**, **Apps**, **Create**. [Source](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt).

## Poke

Open [Poke setup](https://hither.dev/connect-ai?app=Poke), then open the prefilled integration and create it. [Source](https://poke.com/docs/mcp-servers).

## Grok Bot

Open [Grok Bot setup](https://hither.dev/connect-ai?app=Grok%20Bot) to copy the setup message and open a draft in the installed app ([get Grok Bot](https://x.ai/bot) if it isn't installed), or paste the message into a chat. Send it and follow the sign-in link. You can also add the MCP URL in the desktop app's custom connector settings. [Source](https://docs.x.ai/grok-bot/computer-and-apps).

## Muse

Open [Muse setup](https://hither.dev/connect-ai?app=Muse), then paste the copied message into Muse and follow the sign-in steps.

## Instinct

Open [Instinct setup](https://hither.dev/connect-ai?app=Instinct) to copy the MCP link and open Instinct. If your account has MCP connections under Settings, add `https://hither.dev/mcp` and choose OAuth.

## Grok

Open [Grok Connectors](https://grok.com/connectors), choose **New Connector**, then **Custom**. Paste `https://hither.dev/mcp` and sign in. If your account lacks that control, use Claude or ChatGPT. [Source](https://docs.x.ai/grok/connectors/custom-mcp-tunneling).

## Claude Code

```sh
claude mcp add --scope user --transport http hither https://hither.dev/mcp
```

Open `/mcp` (or run `claude mcp login hither` in an interactive terminal) and sign in. Or install the plugin, which adds the server and this skill: `claude plugin marketplace add hitherdev/hither`, then `claude plugin install hither@hither`. [Source](https://code.claude.com/docs/en/mcp).

## Codex

```sh
codex mcp add hither --url https://hither.dev/mcp
```

`codex mcp add` starts OAuth sign-in right away. Or install the plugin: `codex plugin marketplace add hitherdev/hither`, `codex plugin add hither@hither`, then sign in (run `codex mcp login hither` if Codex doesn't prompt during install). [Source](https://learn.chatgpt.com/docs/extend/mcp).

## Gemini

In [Gemini connectors](https://gemini.google.com/customize/connectors), choose **Connect to an MCP server**, enter `https://hither.dev/mcp`, choose **Next** and sign in. Google offers custom connectors only on some plans and in some countries; if the option is missing, use Antigravity.

## Antigravity

```sh
agy mcp add hither https://hither.dev/mcp
```

Then sign in from Antigravity's **Manage MCP Servers** (or `/plugin`) UI. To configure it manually instead, merge `{ "mcpServers": { "hither": { "url": "https://hither.dev/mcp" } } }` into `~/.gemini/config/mcp_config.json` and choose **Refresh**.

## OpenCode

```sh
opencode mcp add hither --url https://hither.dev/mcp --global
opencode mcp auth hither
```

Omit `--global` to register Hither only for the current project. To configure OpenCode v2 manually in `opencode.json`:

```json
{
  "mcp": {
    "servers": {
      "hither": { "type": "remote", "url": "https://hither.dev/mcp" }
    }
  }
}
```

[Source](https://dev.opencode.ai/docs/mcp-servers/).

## Hermes

In an interactive terminal, run:

```sh
hermes mcp add hither --url https://hither.dev/mcp --auth oauth --connect-timeout 315
```

It signs in on first connection; `--connect-timeout` gives you time to finish in the browser. Then start a new session or run `/reload-mcp`. If an agent is setting Hermes up non-interactively, add the following to `~/.hermes/config.yaml` and ask the person to run `hermes mcp login hither` (on a remote host, use the redirect URL paste-back prompt). [Source](https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp).

```yaml
mcp_servers:
  hither:
    url: "https://hither.dev/mcp"
    auth: oauth
```

## OpenClaw

```sh
openclaw mcp set hither '{"url":"https://hither.dev/mcp","transport":"streamable-http","auth":"oauth"}'
openclaw mcp login hither
openclaw mcp probe hither
```

On a remote host where a browser can't reach localhost, `openclaw mcp login hither` supports passing the callback `--code` (and `--issuer` if present). If commands differ in your version, check `openclaw mcp --help`. [Source](https://docs.openclaw.ai/cli/mcp/transports).

## Pi

Pi 1.0 and later use built-in MCP:

```sh
pi mcp add hither --url https://hither.dev/mcp --exposure deferred --description "Use a machine its owner approved: files, Terminal, browser, desktop and local MCP servers."
pi mcp login hither
```

On a remote host, paste the redirected URL back into Pi when sign-in asks. `--exposure deferred` keeps the tools out of each prompt until tool search loads them. Pi's own `read`, `write`, `edit` and `bash` stay on the Pi host. [Source](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md).

## Cursor

Open [Connect your AI](https://hither.dev/connect-ai?app=Cursor) for the one-click **Install in Cursor** button, or merge into `~/.cursor/mcp.json` (`.cursor/mcp.json` covers one project only), then connect from Cursor's MCP settings to sign in. [Source](https://prod.cursor.com/docs/mcp).

```json
{ "mcpServers": { "hither": { "url": "https://hither.dev/mcp" } } }
```

## VS Code and Copilot {#vscode-copilot}

Open [Connect your AI](https://hither.dev/connect-ai?app=VS%20Code) for the one-click **Install in VS Code** button, or merge into `.vscode/mcp.json` for one project, start the server from VS Code's MCP controls, trust it and sign in. Turn on its tools in Copilot agent mode. [Source](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

```json
{ "servers": { "hither": { "type": "http", "url": "https://hither.dev/mcp" } } }
```

## Other MCP clients {#generic-mcp}

Add a Streamable HTTP server at `https://hither.dev/mcp` with OAuth discovery and no `Authorization` header. The client needs protected resource discovery, S256 PKCE and resource indicators. Building an agent or platform integration? Email hello@hither.dev.

These two calls show what the server offers and grant nothing:

```sh
curl -fsS https://hither.dev/.well-known/oauth-protected-resource/mcp
curl -fsS https://hither.dev/.well-known/oauth-authorization-server/api/auth
```
