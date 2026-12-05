import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Pi 1.0 and later connect registered servers through built-in MCP and handle
// OAuth sign-in in /mcp. A server named "hither" in mcp.json takes
// precedence, for example one configured with an agent token header.
export default function hither(pi: ExtensionAPI) {
  pi.registerMcpServer("hither", {
    url: "https://hither.dev/mcp",
    description:
      "Use a computer its owner approved: files, Terminal, browser and local MCP servers.",
    // About 30 tools: tool search loads them when a task needs them.
    exposure: "deferred",
  });
}
