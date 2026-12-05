/** Self-declared client and app names, folded into a fixed set. */
const clientMatchers = [
  ["claude_code", /claude[\s_-]*code/],
  ["claude", /claude/],
  ["codex", /codex/],
  ["chatgpt", /chatgpt|openai/],
  ["antigravity", /antigravity/],
  ["gemini", /gemini/],
  ["cursor", /cursor/],
  ["vscode", /vs[\s_-]*code|visual studio code|copilot/],
  ["grok_bot", /grok[\s_-]*bot/],
  ["grok", /grok/],
  ["poke", /poke/],
  ["muse", /\bmuse\b/],
  ["instinct", /instinct/],
  ["openclaw", /openclaw/],
  ["hermes", /hermes/],
  ["opencode", /opencode/],
  ["pi", /\bpi\b/],
] as const;
export const clientLabels = [
  ...clientMatchers.map(([label]) => label),
  "other",
] as const;
export type Client = (typeof clientLabels)[number];

export function clientLabel(name: string | null | undefined): Client {
  const lowered = (name ?? "").toLowerCase();
  return (
    clientMatchers.find(([, pattern]) => pattern.test(lowered))?.[0] ?? "other"
  );
}
