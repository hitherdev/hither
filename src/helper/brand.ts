// Display only. App names and MCP metadata are self-reported, never credentials.
const agents = new Map([
  ["claude", "claude"],
  ["claudedesktop", "claude"],
  ["claudecode", "claudecode"],
  ["codex", "codex"],
  ["codexcli", "codex"],
  ["codexdesktop", "codex"],
  ["openai", "openai"],
  ["chatgpt", "openai"],
  ["cursor", "cursor"],
  ["gemini", "gemini"],
  ["googlegemini", "gemini"],
  ["geminicli", "gemini"],
  ["googleantigravity", "antigravity"],
  ["antigravity", "antigravity"],
  ["vscode", "vscode"],
  ["visualstudiocode", "vscode"],
  ["grok", "grok"],
  ["grokbot", "grokbot"],
  ["openclaw", "openclaw"],
  ["hermesagent", "hermesagent"],
  ["poke", "poke"],
  ["instinct", "instinct"],
]);
function key(name: string) {
  return name.toLowerCase().replaceAll(/[ ._-]/g, "");
}
export function agentIcon(name: string) {
  return agents.get(key(name));
}

const services = new Set([
  "github",
  "gitlab",
  "sentry",
  "stripe",
  "linear",
  "slack",
  "figma",
  "cloudflare",
  "notion",
  "playwright",
  "supabase",
  "vercel",
  "docker",
  "postgres",
  "atlassian",
  "googlecalendar",
  "context7",
  "chrome",
]);
const aliases = new Map([
  ["postgresql", "postgres"],
  ["chromedevtools", "chrome"],
  ["githubcopilot", "github"],
  ["upstashcontext7", "context7"],
]);

export function serviceIcon(name: string, endpoint?: string) {
  const id = key(name)
    .replace(/^(?:mcpserver|server|mcp)/, "")
    .replace(/(?:mcpserver|mcp)$/, "");
  const service = aliases.get(id) ?? id;
  if (services.has(service)) {
    return service;
  }
  const domain = endpoint
    ?.toLowerCase()
    .match(/^(?:mcp\.|api\.)?([a-z0-9-]+)\.(?:com|io|dev|app|net)$/)?.[1];
  return domain && services.has(domain) ? domain : undefined;
}
