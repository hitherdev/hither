import apps from "../../skills/hither/references/apps.md?raw";
import browserSessions from "../../skills/hither/references/browser-sessions.md?raw";
import gettingStarted from "../../skills/hither/references/getting-started.md?raw";
import howItWorks from "../../skills/hither/references/how-it-works.md?raw";
import operations from "../../skills/hither/references/operations.md?raw";
import security from "../../skills/hither/references/security.md?raw";
import skillFeedback from "../../skills/hither/references/skill-feedback.md?raw";
import troubleshooting from "../../skills/hither/references/troubleshooting.md?raw";
import skill from "../../skills/hither/SKILL.md?raw";
import {
  guideMetadata,
  guideTopics,
  isGuideName,
  productSummary,
  publicCapabilities,
} from "../../src/shared/guides";
import type {
  GuideMeta,
  GuideName,
  GuideSection,
} from "../../src/shared/guides";
import { serverCardPath } from "./discovery-paths";
import { guidePath } from "./guide-pages";

export {
  guideTopics as guideNames,
  isGuideName,
} from "../../src/shared/guides";
export type { GuideName } from "../../src/shared/guides";
export { guidePath } from "./guide-pages";

const guideBodies: Record<GuideName, string> = {
  "getting-started": gettingStarted,
  "how-it-works": howItWorks,
  apps,
  security,
  operations,
  "browser-sessions": browserSessions,
  troubleshooting,
  "skill-feedback": skillFeedback,
};

/**
 * Public guides, combining shared metadata (`src/shared/guides.ts`) with the
 * bundled Markdown sources. Each renders at guidePath(<key>) and `/docs/<key>.md`.
 */
export const agentGuides = Object.fromEntries(
  guideTopics.map((name) => [
    name,
    { ...guideMetadata[name], body: guideBodies[name] },
  ])
) as Record<GuideName, GuideMeta & { body: string }>;

/**
 * Guides merged into another page keep their old links working. Each old
 * app page is now a section of `apps` whose heading id is the old slug.
 */
const appSlugs = [
  "claude",
  "chatgpt",
  "gemini",
  "poke",
  "grok",
  "grok-bot",
  "muse",
  "instinct",
  "claude-code",
  "codex",
  "antigravity",
  "cursor",
  "vscode-copilot",
  "opencode",
  "hermes",
  "openclaw",
  "pi",
  "generic-mcp",
];
const movedGuides: Record<string, GuideName> = {
  "approve-on-your-computer": "security",
  ...Object.fromEntries(appSlugs.map((slug) => [slug, "apps" as const])),
};

const guidePattern =
  /^\/(?:docs|references|skills\/hither\/references)\/([a-z-]+)(?:\.md)?$/;

/** The HTML URL for a guide name, following merges to the new section. */
function htmlGuideURL(name: string) {
  const moved = Object.hasOwn(movedGuides, name)
    ? movedGuides[name]
    : undefined;
  if (moved) {
    const section = appSlugs.includes(name) ? `#${name}` : "";
    return `${guidePath(moved)}${section}`;
  }
  return isGuideName(name) ? guidePath(name) : null;
}

/**
 * A permanent redirect for an old guide URL: `/docs?guide=<name>` (the
 * previous scheme), or a merged guide's HTML or Markdown path.
 */
function movedGuide(url: URL): Response | null {
  const queried =
    url.pathname === "/docs" ? url.searchParams.get("guide") : null;
  if (queried !== null) {
    const location = htmlGuideURL(queried);
    return location ? Response.redirect(`${url.origin}${location}`, 301) : null;
  }
  const old = guidePattern.exec(url.pathname)?.[1];
  if (!old || !Object.hasOwn(movedGuides, old)) {
    return null;
  }
  const html =
    url.pathname.startsWith("/docs/") && !url.pathname.endsWith(".md");
  const location = html ? htmlGuideURL(old) : `/docs/${movedGuides[old]}.md`;
  return Response.redirect(`${url.origin}${location}`, 301);
}

/**
 * A guide heading and its anchor. `## Title {#id}` sets the id explicitly,
 * so a renamed section can keep an old link working.
 */
export function guideHeading(text: string) {
  const explicit = /^(.*?)\s*\{#([a-z0-9-]+)\}$/.exec(text);
  const label = explicit?.[1] ?? text;
  const id =
    explicit?.[2] ??
    label
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "");
  return { label, id };
}

function guideList(section: GuideSection) {
  return guideTopics
    .filter((name) => guideMetadata[name].section === section)
    .map(
      (name) =>
        `- [${guideMetadata[name].title}]({{origin}}/docs/${name}.md): ${guideMetadata[name].description}`
    )
    .join("\n");
}

// Follows https://llmstxt.org: H1, summary blockquote, notes, H2 link lists.
// It only points. Rules live in the skill and the guides.
const home = `# Hither

> ${productSummary}

Agents: start at {{origin}}/skill.md.

## Start here

${guideList("start")}

## For agents

- [Agent skill]({{origin}}/skill.md): connect, work and stop, in one file
${guideList("agents")}

## Help

${guideList("help")}

## Optional

${guideList("optional")}
- [All guides in one file]({{origin}}/llms-full.txt)
- [Agent manifest]({{origin}}/agent.json): machine-readable MCP address and capabilities
- [MCP server card]({{origin}}${serverCardPath}): metadata for MCP clients before they connect
`;

export function resolveDoc(body: string, origin: string) {
  return body.replaceAll("{{origin}}", origin);
}

export function agentDocument(request: Request): Response | null {
  const url = new URL(request.url);
  const path = url.pathname;
  const moved = movedGuide(url);
  if (moved) {
    return moved;
  }
  if (path === "/agent.json") {
    return manifest(request, url.origin);
  }
  const accept = request.headers.get("Accept") ?? "";
  const selected =
    path === "/docs" && prefersMarkdown(accept)
      ? "/docs/getting-started.md"
      : path;
  const doc = documentBody(selected, accept);
  if (doc === null) {
    return null;
  }
  const type = path.endsWith(".txt") ? "text/plain; charset=utf-8" : undefined;
  return publicDocument(request, resolveDoc(doc.body, url.origin), {
    type,
    canonical: doc.canonical,
  });
}

/** A Markdown body and the HTML page search engines should index instead. */
interface AgentDocument {
  body: string;
  canonical?: string;
}

function documentBody(path: string, accept: string): AgentDocument | null {
  const fixed: Record<string, AgentDocument> = {
    "/skill.md": { body: skill, canonical: "/skill.md" },
    "/skills/hither/SKILL.md": { body: skill, canonical: "/skill.md" },
    "/llms.txt": { body: home },
    "/index.md": { body: home, canonical: "/" },
  };
  const exact = fixed[path];
  if (exact) {
    return exact;
  }
  if (path === "/llms-full.txt") {
    return {
      body: [
        home,
        skill,
        ...guideTopics.map((name) => agentGuides[name].body),
      ].join("\n\n"),
    };
  }
  if (path === "/" && prefersMarkdown(accept)) {
    return { body: home, canonical: "/" };
  }
  const name = guidePattern.exec(path)?.[1];
  // /docs/<name> is the HTML page unless the client asks for Markdown.
  const htmlPage =
    path.startsWith("/docs/") &&
    !path.endsWith(".md") &&
    !prefersMarkdown(accept);
  return isGuideName(name) && !htmlPage
    ? { body: agentGuides[name].body, canonical: guidePath(name) }
    : null;
}

export function preference(accept: string, type: string) {
  const range = accept
    .split(",")
    .find((part) => (part.split(";")[0] ?? "").trim().toLowerCase() === type);
  if (!range) {
    return 0;
  }
  const quality = /;\s*q=([\d.]+)/i.exec(range)?.[1];
  return quality === undefined ? 1 : Number(quality);
}

function prefersMarkdown(accept: string) {
  return (
    preference(accept, "text/markdown") > 0 &&
    preference(accept, "text/markdown") >= preference(accept, "text/html")
  );
}

// In development, Vite fetches the guides through this Worker as raw imports.
function viteRawImport(url: URL, type: string) {
  return (
    import.meta.env.DEV &&
    url.searchParams.has("import") &&
    url.searchParams.has("raw") &&
    type.startsWith("text/markdown")
  );
}

// Server Card discovery requires these for browser clients, including the
// preflight sent when a client adds If-None-Match (SEP-2127 discovery.md).
const publicCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
  "Access-Control-Expose-Headers": "ETag",
};

/** Answers a CORS preflight or refuses a write; null means serve the body. */
function methodResponse(method: string, cors: boolean) {
  if (cors && method === "OPTIONS") {
    return new Response(null, { status: 204, headers: publicCors });
  }
  if (method === "GET" || method === "HEAD") {
    return null;
  }
  return new Response("Method not allowed", {
    status: 405,
    headers: { Allow: "GET, HEAD" },
  });
}

export function publicDocument(
  request: Request,
  source: string,
  {
    type: sourceType = "text/markdown; charset=utf-8",
    canonical,
    cors = false,
  }: { type?: string; canonical?: string; cors?: boolean } = {}
) {
  const early = methodResponse(request.method, cors);
  if (early) {
    return early;
  }
  let body = source;
  let type = sourceType;
  let cacheControl = "public, max-age=300, stale-while-revalidate=3600";
  const url = new URL(request.url);
  if (viteRawImport(url, sourceType)) {
    body = `export default ${JSON.stringify(body)};`;
    type = "application/javascript; charset=utf-8";
    cacheControl = "no-store";
  }
  const headers = new Headers({
    "Content-Type": type,
    "Cache-Control": cacheControl,
    Vary: "Accept",
    "X-Content-Type-Options": "nosniff",
    Link: [
      canonical && `<${url.origin}${canonical}>; rel="canonical"`,
      '</llms.txt>; rel="describedby"; type="text/plain"',
    ]
      .filter(Boolean)
      .join(", "),
  });
  if (cors) {
    for (const [name, value] of Object.entries(publicCors)) {
      headers.set(name, value);
    }
  }
  return new Response(request.method === "HEAD" ? null : body, { headers });
}

function manifest(request: Request, origin: string) {
  return publicDocument(
    request,
    JSON.stringify({
      name: "hither",
      skill: `${origin}/skill.md`,
      documentation: `${origin}/llms.txt`,
      serverCard: `${origin}${serverCardPath}`,
      mcp: {
        url: `${origin}/mcp`,
        transport: "streamable-http",
        authentication: "oauth",
      },
      onboarding: {
        selfServiceRequests: true,
        connectBeforeSignup: true,
        oauth: true,
        localApprovalRequired: true,
      },
      capabilities: publicCapabilities,
    }),
    { type: "application/json; charset=utf-8", cors: true }
  );
}
