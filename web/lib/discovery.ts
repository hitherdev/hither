import { createHash } from "node:crypto";

import {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";

import skill from "../../skills/hither/SKILL.md?raw";
import { mcpServerInfo, mcpServerMetadata } from "../../src/server/mcp";
import { favicon } from "../../src/shared/branding";
import { serverCardDescription } from "../../src/shared/guides";
import {
  guideNames,
  guidePath,
  preference,
  publicDocument,
  resolveDoc,
} from "./agent-docs";
import { aiCatalogPath, serverCardPath } from "./discovery-paths";
import { siteName } from "./site";

const jsonType = "application/json; charset=utf-8";
const serverCardType = "application/mcp-server-card+json";

/** Crawler and MCP discovery files served directly by the Worker. */
export function discoveryDocument(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname === "/favicon.ico") {
    return Response.redirect(`${url.origin}${favicon.path}`, 301);
  }
  if (url.pathname === serverCardPath || url.pathname === "/mcp/server-card") {
    const accept = request.headers.get("Accept") ?? "";
    const cardPreference = preference(accept, serverCardType);
    return publicDocument(request, JSON.stringify(serverCard(url)), {
      type:
        url.pathname === "/mcp/server-card" ||
        (cardPreference > 0 &&
          cardPreference >= preference(accept, "application/json"))
          ? serverCardType
          : jsonType,
      cors: true,
    });
  }
  const files: Partial<Record<string, () => [string, string, boolean?]>> = {
    "/robots.txt": () => [robots(url.origin), "text/plain; charset=utf-8"],
    "/sitemap.xml": () => [
      sitemap(url.origin),
      "application/xml; charset=utf-8",
    ],
    [aiCatalogPath]: () => [JSON.stringify(aiCatalog(url)), jsonType, true],
    "/.well-known/agent-skills/index.json": () => [
      JSON.stringify({
        $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
        skills: [skillDiscoveryEntry(url.origin)],
      }),
      jsonType,
      true,
    ],
  };
  const file = files[url.pathname];
  if (!file) {
    return null;
  }
  const [body, type, cors] = file();
  return publicDocument(request, body, { type, cors });
}

/** Pages worth indexing. Everything else is private, an API or an alias. */
function publicPages() {
  return [
    "/",
    "/connect-ai",
    "/privacy",
    "/terms",
    "/support",
    ...guideNames.map(guidePath),
  ];
}

// Search, AI search and AI training crawlers are all welcome. Each named
// group repeats the rules because a crawler that matches a named group
// ignores the * group (RFC 9309, section 2.2.1).
const crawlers = [
  "Googlebot",
  "Bingbot",
  "Applebot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "GPTBot",
  "Claude-SearchBot",
  "Claude-User",
  "ClaudeBot",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "ExaSearchBot",
];
const crawlRules = [
  "Content-Signal: search=yes, ai-input=yes, ai-train=yes",
  "Allow: /",
  "Disallow: /api/",
  "Disallow: /oauth/",
  "Disallow: /_serverFn/",
].join("\n");

function robots(origin: string) {
  return `# Hither welcomes search engines and AI crawlers, including for AI training.
# Setup, sign-in and dashboard pages send X-Robots-Tag: noindex.
# Agent guide index: ${origin}/llms.txt

User-agent: *
${crawlRules}

${crawlers.map((name) => `User-agent: ${name}`).join("\n")}
${crawlRules}

Sitemap: ${origin}/sitemap.xml
`;
}

function sitemap(origin: string) {
  const urls = publicPages()
    .map((path) => `  <url><loc>${origin}${path}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

function serverCard(url: URL) {
  return {
    $schema:
      "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    ...mcpServerMetadata(url.origin),
    name: "dev.hither/hither",
    description: serverCardDescription,
    serverInfo: { ...mcpServerInfo, title: siteName },
    protocolVersion: LATEST_PROTOCOL_VERSION,
    transport: { type: "streamable-http", endpoint: "/mcp" },
    capabilities: { tools: {}, resources: {} },
    remotes: [
      {
        type: "streamable-http",
        url: `${url.origin}/mcp`,
        supportedProtocolVersions: [
          "2026-07-28",
          ...SUPPORTED_PROTOCOL_VERSIONS,
        ],
      },
    ],
  };
}

function aiCatalog(url: URL) {
  return {
    specVersion: "1.0",
    host: {
      domain: url.hostname,
      name: siteName,
      displayName: siteName,
      url: `${url.origin}/`,
    },
    entries: [
      {
        identifier: `urn:air:${url.hostname}:mcp:${mcpServerInfo.name}`,
        displayName: siteName,
        type: serverCardType,
        url: `${url.origin}${serverCardPath}`,
        representativeQueries: [
          "Help me connect my laptop so you can work on it after I approve.",
          "Find the latest project notes in the folder I shared.",
          "Run the test suite in my local project and summarize the results.",
        ],
      },
    ],
  };
}

function skillDiscoveryEntry(origin: string) {
  const body = resolveDoc(skill, origin);
  const description = /^description: (.+)$/m.exec(body)?.[1];
  if (!description) {
    throw new Error("Hither skill is missing its frontmatter description");
  }
  return {
    name: "hither",
    type: "skill-md",
    description,
    url: `${origin}/skill.md`,
    digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
  };
}
