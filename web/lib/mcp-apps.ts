import { clientLabel } from "../../src/shared/client-label";
import type { AppSelection } from "../../src/shared/product-events";

export const appNames = [
  "Claude",
  "ChatGPT",
  "Gemini",
  "Poke",
  "Grok Bot",
  "Muse",
  "Instinct",
  "OpenClaw",
  "Hermes Agent",
  "Claude Code",
  "Codex",
  "Antigravity",
  "Pi",
  "Grok",
  "Cursor",
  "VS Code",
  "OpenCode",
  "Other",
] as const;

export type AppName = (typeof appNames)[number];

export const connectionPrompt =
  "Use Hither to connect my machine. Give me the approval link and wait until it is online before working on it.";

export interface AppSetup {
  section: string;
  step: string;
  /** `place` names where the link goes, for the toast shown before leaving. */
  launch?: {
    label: string;
    href: string;
    place: string;
    copy?: string;
    /** Where to get the app when its own link scheme isn't installed. */
    fallback?: { label: string; href: string };
  };
  prompt?: string;
  command?: string;
  afterAdd?: string;
  /** A plugin adds the server and the Hither skill in one command. */
  /** `signIn` ends the toast's one line: "Copied. Run it, then …". */
  plugin?: { command: string; next: string; signIn: string };
}

export function mcpApps(origin: string): Record<AppName, AppSetup> {
  const url = `${origin}/mcp`;
  const encodedUrl = encodeURIComponent(url);
  const grokBotPrompt = `Add the MCP server ${url} and connect it.`;

  return {
    Claude: {
      section: "claude",
      step: "Review the custom connector form. If needed, choose Add, Custom, and Web, then paste the MCP link.",
      launch: {
        label: "Open Claude connector",
        place: "Claude connectors",
        href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hither&connectorUrl=${encodedUrl}`,
      },
    },
    ChatGPT: {
      section: "chatgpt",
      step: "In Plugins, select the plus button, then Add custom MCP server. Paste the MCP link and choose OAuth. Your workspace may require administrator approval.",
      launch: {
        label: "Copy link and open ChatGPT",
        place: "ChatGPT plugins",
        href: "https://chatgpt.com/plugins",
        copy: url,
      },
    },
    Gemini: {
      section: "gemini",
      step: "In Connectors, choose Connect to an MCP server. Paste the MCP link, choose Next and sign in. Google may limit custom connectors to some plans and countries.",
      launch: {
        label: "Copy link and open Gemini",
        href: "https://gemini.google.com/customize/connectors",
        place: "Gemini connectors",
        copy: url,
      },
    },
    Poke: {
      section: "poke",
      step: "Create the prefilled integration and sign in to Hither.",
      launch: {
        label: "Open Poke integration",
        place: "Poke integrations",
        href: `https://poke.com/integrations/new?name=Hither&url=${encodedUrl}`,
      },
    },
    "Grok Bot": {
      section: "grok-bot",
      step: "Send the setup message in Grok Bot and follow its sign-in link. If the draft is empty, paste the copied message.",
      launch: {
        label: "Copy message and open Grok Bot",
        place: "Grok Bot",
        href: `grokbot://app/v1/prompt?text=${encodeURIComponent(grokBotPrompt)}`,
        copy: grokBotPrompt,
        fallback: { label: "Get Grok Bot", href: "https://x.ai/bot" },
      },
      prompt: grokBotPrompt,
    },
    Muse: {
      section: "muse",
      step: "Paste the setup message into Muse and follow its sign-in steps if offered.",
      launch: {
        label: "Copy message and open Muse",
        place: "Muse",
        href: "https://muse.ai/",
        copy: `Create a custom connector for the MCP server ${url} using OAuth.`,
      },
    },
    Instinct: {
      section: "instinct",
      step: "If your account has MCP connections under Settings, create a connection with this link and choose OAuth.",
      launch: {
        label: "Copy link and open Instinct",
        place: "Instinct",
        href: "https://app.instinct.com/",
        copy: url,
      },
    },
    OpenClaw: {
      section: "openclaw",
      step: "Paste the setup message into a direct chat with your agent, or run the command on its host.",
      command: `openclaw mcp set hither '${JSON.stringify({ url, transport: "streamable-http", auth: "oauth" })}' && openclaw mcp login hither`,
    },
    "Hermes Agent": {
      section: "hermes",
      step: "Paste the setup message into Hermes, or run the command in an interactive terminal. After sign-in, run /reload-mcp or start a new session.",
      prompt: `Add Hither to ~/.hermes/config.yaml under mcp_servers as hither with url "${url}" and auth: oauth. Then ask me to run hermes mcp login hither and /reload-mcp.`,
      command: `hermes mcp add hither --url ${url} --auth oauth --connect-timeout 315`,
      afterAdd: "After sign-in, reload the MCP tools.",
    },
    "Claude Code": {
      section: "claude-code",
      step: "Paste the setup message into Claude Code, or run the command in your terminal. Open /mcp to sign in.",
      command: `claude mcp add --scope user --transport http hither ${url}`,
      afterAdd: "Tell me to open /mcp to sign in.",
      plugin: {
        command:
          "claude plugin marketplace add hitherdev/hither && claude plugin install hither@hither",
        next: "Run it in your terminal, then open /mcp in Claude Code to sign in.",
        signIn: "/mcp to sign in",
      },
    },
    Codex: {
      section: "codex",
      step: "Paste the setup message into Codex, or run the command in your terminal. Start a new session if Hither's tools don't appear.",
      command: `codex mcp add hither --url ${url}`,
      plugin: {
        command:
          "codex plugin marketplace add hitherdev/hither && codex plugin add hither@hither",
        next: "Run it in your terminal, then run codex mcp login hither to sign in.",
        signIn: "codex mcp login hither",
      },
    },
    Antigravity: {
      section: "antigravity",
      step: "Paste the setup message into Antigravity, or run the command in your terminal. Then sign in from Manage MCP Servers or /plugin.",
      command: `agy mcp add hither ${url}`,
      afterAdd: "Tell me to sign in from Manage MCP Servers or /plugin.",
    },
    Pi: {
      section: "pi",
      step: "Paste the setup message into Pi, or run the command in your terminal. On a remote host, Pi may ask you to paste the redirected URL into its login prompt.",
      command: `pi mcp add hither --url ${url} --exposure deferred && pi mcp login hither`,
    },
    Grok: {
      section: "grok",
      step: "Choose New Connector, then Custom. Paste the MCP link and sign in.",
      launch: {
        label: "Copy link and open Grok",
        place: "Grok connectors",
        href: "https://grok.com/connectors",
        copy: url,
      },
    },
    Cursor: {
      section: "cursor",
      step: "Review the server in Cursor, then connect it from MCP settings.",
      launch: {
        label: "Install in Cursor",
        place: "Cursor",
        href: `cursor://anysphere.cursor-deeplink/mcp/install?name=hither&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`,
      },
    },
    "VS Code": {
      section: "vscode-copilot",
      step: "Review the server in VS Code, then start it and sign in from the MCP controls.",
      launch: {
        label: "Install in VS Code",
        place: "VS Code",
        href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "hither", type: "http", url }))}`,
      },
    },
    OpenCode: {
      section: "opencode",
      step: "Paste the setup message into OpenCode, or run the command in your terminal.",
      command: `opencode mcp add hither --url ${url} --global && opencode mcp auth hither`,
    },
    Other: {
      section: "generic-mcp",
      step: "Add a remote Streamable HTTP server in your app's MCP settings. Paste the MCP link and choose OAuth.",
    },
  };
}

export function installPrompt(command: string, nextStep = "") {
  return `Set up the Hither MCP server for this agent. If Hither is already registered, reuse that entry. Otherwise run: ${command}\nTell me when you need me to sign in. ${nextStep}`.trimEnd();
}

/** What happens when someone picks an app: copy `copy`, then open `href`. */
export interface Handoff {
  message: string;
  copy?: string;
  href?: string;
  fallback?: { label: string; href: string };
  /** Reported once the handoff starts, for which apps people choose. */
  selection?: AppSelection;
}

export function appSelection(
  app: AppName,
  surface: AppSelection["surface"],
  action: AppSelection["action"]
): AppSelection {
  return { app: clientLabel(app), surface, action };
}

export function appHandoff(
  app: AppName,
  setup: AppSetup,
  url: string,
  surface: AppSelection["surface"]
): Handoff {
  if (setup.plugin) {
    return {
      copy: setup.plugin.command,
      message: `Copied. Run it, then ${setup.plugin.signIn}.`,
      selection: appSelection(app, surface, "copy_setup"),
    };
  }
  if (setup.launch) {
    return {
      ...launchHandoff(setup.launch, url),
      selection: appSelection(app, surface, "open_link"),
    };
  }
  if (setup.prompt ?? setup.command) {
    return {
      copy: setup.prompt ?? installPrompt(setup.command ?? "", setup.afterAdd),
      message: `Copied. Paste it into ${app}.`,
      selection: appSelection(app, surface, "copy_setup"),
    };
  }
  return {
    copy: url,
    message: "MCP link copied. Add it in MCP settings.",
    selection: appSelection(app, surface, "copy_mcp_url"),
  };
}

function launchHandoff(
  launch: NonNullable<AppSetup["launch"]>,
  url: string
): Handoff {
  const { href, place, copy, fallback } = launch;
  const extra = fallback ? { fallback } : {};
  if (copy === undefined) {
    return { href, message: `Opening ${place}…`, ...extra };
  }
  const what = copy === url ? "MCP link copied" : "Copied";
  return { href, copy, message: `${what}. Opening ${place}…`, ...extra };
}
