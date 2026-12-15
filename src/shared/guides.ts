export type GuideSection = "start" | "agents" | "help" | "optional";

export interface GuideMeta {
  title: string;
  description: string;
  section: GuideSection;
}

/**
 * Single source of truth for public guides and discovery copy.
 * Used by MCP `help guide` + resources (`src/server/mcp-guides.ts`),
 * `/docs/*` + `/llms.txt` + `/agent.json` (`web/lib/agent-docs.ts`),
 * and `/.well-known/mcp/server-card.json` (`web/lib/discovery.ts`).
 */
export const guideMetadata = {
  "getting-started": {
    title: "Connect your machine",
    description:
      "Add Hither to your AI app, approve a laptop, desktop or server, keep access past 24 hours, and stop it.",
    section: "start",
  },
  "how-it-works": {
    title: "How Hither works",
    description:
      "Machines, the helper, agents, connections, temporary vs. lasting access, offline queueing, and time limits.",
    section: "start",
  },
  apps: {
    title: "Add Hither to your AI app",
    description:
      "Verified MCP setup for Claude, ChatGPT, Gemini, Poke, Grok, Grok Bot, Muse, Instinct, Claude Code, Codex, Antigravity, OpenCode, Hermes, OpenClaw, Pi, Cursor and VS Code.",
    section: "start",
  },
  security: {
    title: "Approve and stop access",
    description:
      "What each permission allows, how the Terminal sandbox works, Hither's privacy rules, and every way to stop access.",
    section: "start",
  },
  operations: {
    title: "Use the machine",
    description:
      "For agents: files, Terminal sessions, large transfers, browser (beta), desktop (beta), local MCP servers, offline queueing and resolving unknown outcomes.",
    section: "agents",
  },
  "browser-sessions": {
    title: "Reuse browser sign-ins",
    description:
      "Copy your browser's sign-ins into the separate Chromium browser an approved agent uses on your machine.",
    section: "help",
  },
  troubleshooting: {
    title: "Troubleshooting",
    description:
      "Symptoms, likely causes and fixes for setup issues, permission refusals, offline machines, macOS grants and unknown outcomes.",
    section: "help",
  },
  "skill-feedback": {
    title: "Report a Hither problem",
    description:
      "How an agent files a bug or feedback report and what context to include.",
    section: "optional",
  },
} as const satisfies Record<string, GuideMeta>;

export type GuideName = keyof typeof guideMetadata;

export const guideTopics = Object.keys(guideMetadata) as [
  GuideName,
  ...GuideName[],
];

export function isGuideName(name: string | undefined): name is GuideName {
  return name !== undefined && Object.hasOwn(guideMetadata, name);
}

/** One-sentence summary for `/llms.txt` and agent front doors. */
export const productSummary =
  "Hither lets your AI agent run its tools on another machine you approve: a laptop, a desktop, a CI runner, or a staging or production server.";

/** MCP Server Card description (SEP-2127 caps this at 100 characters). */
export const serverCardDescription =
  "Use an approved machine remotely: files, Terminal, browser, desktop and local MCP.";

/** Public capabilities advertised in `/agent.json`. */
export const publicCapabilities = [
  "files",
  "terminal",
  "transfers",
  "browser",
  "desktop",
  "local-mcp",
  "offline-queue",
] as const;
