import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Pi 1.0 and later connect registered servers through built-in MCP and handle
// OAuth sign-in in /mcp. A server named "hither" in mcp.json takes precedence.
export default function hither(pi: ExtensionAPI) {
  pi.registerMcpServer("hither", {
    url: "https://hither.dev/mcp",
    description:
      "Use a machine its owner approved: files, Terminal, browser, desktop and local MCP servers.",
    exposure: "deferred",
  });
}
