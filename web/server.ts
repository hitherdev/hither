import handler from "@tanstack/react-start/server-entry";

import { consoleRoute } from "../src/server/console/console";
import { withRequestDatabase } from "../src/server/db/request";
import { createRouter } from "../src/server/router";
import backend from "../src/server/worker";
import { ApiError } from "../src/shared/api-error";
import { agentDocument, isGuideName } from "./lib/agent-docs";
import { createAuth, authConfigured } from "./lib/auth.server";
import { discardUnreadBody } from "./lib/discard-body";
import { discoveryDocument } from "./lib/discovery";
import { aiCatalogPath } from "./lib/discovery-paths";
import { docsSearch } from "./lib/docs-search";
import { prerenderOrigin } from "./lib/prerender";

export { DeviceConnection, AgentEvents } from "../src/server/worker";

const app = createRouter({
  async before(c) {
    const request = c.req.raw;
    const documentation = publicFile(request, c.env);
    if (documentation) {
      return documentation;
    }
    const guide = await prerenderedGuide(request, c.env);
    if (guide) {
      return privateResponse(guide, request);
    }
    return null;
  },
  client: (c) => clientDownload(c.req.raw, c.env),
  console: async (c) => await authenticatedConsole(c.req.raw, c.env),
  async auth(c) {
    if (!authConfigured(c.env)) {
      return Response.json(
        { message: "Sign-in is not configured yet." },
        { status: 503 }
      );
    }
    const request = c.req.raw;
    const limited = await limitAuth(request, c.env);
    return privateResponse(
      limited ?? (await createAuth(c.env).handler(request)),
      request
    );
  },
  complete: discardUnreadBody,
  async fallback(c) {
    const request = c.req.raw;
    return privateResponse(
      await handler.fetch(request, {
        context: {
          env: c.env,
          executionContext: c.executionCtx as ExecutionContext,
        },
      }),
      request
    );
  },
});
export default {
  scheduled: async (event: ScheduledController, env: WorkerEnv) =>
    await backend.scheduled(event, env),
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext) {
    return await withRequestDatabase(
      request,
      env,
      async (requestEnv) => await app.fetch(request, requestEnv, ctx)
    );
  },
} satisfies ExportedHandler<WorkerEnv>;

const authWeights = new Map([
  ["/api/auth/sign-up/email", 10],
  ["/api/auth/sign-in/email", 6],
  ["/api/auth/email-otp/send-verification-otp", 10],
  ["/api/auth/sign-in/email-otp", 6],
]);

async function limitAuth(request: Request, env: Env) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  const { success } = await env.AUTH_RATE_LIMIT.limit({
    key: request.headers.get("CF-Connecting-IP") ?? "local",
    delta: authWeights.get(path) ?? 1,
  });
  if (success) {
    return null;
  }
  return Response.json(
    { message: "Too many requests. Please try again later." },
    {
      status: 429,
      statusText: "Too Many Requests",
      headers: { "Retry-After": "60", "X-Retry-After": "60" },
    }
  );
}

/** Discovery files, agent documents and docs search, served before routing. */
function publicFile(request: Request, _env: Env) {
  return (
    discoveryDocument(request) ?? agentDocument(request) ?? docsSearch(request)
  );
}

/**
 * Serves prerendered /docs static assets to skip SSR on HTML views while still
 * running the Worker first so agents requesting Markdown get the raw guide.
 * Falls back to SSR when the prerendered asset does not exist (e.g., dev).
 */
async function prerenderedGuide(request: Request, env: Env) {
  const url = new URL(request.url);
  const guide = /^\/docs\/([a-z-]+)$/.exec(url.pathname)?.[1];
  const docsPage = url.pathname === "/docs" || isGuideName(guide);
  if (request.method !== "GET" || url.search || !docsPage) {
    return null;
  }
  // Static Assets serves the prerendered docs.html or docs/<guide>.html here.
  const asset = await env.ASSETS.fetch(new URL(url.pathname, url));
  if (!asset.ok) {
    return null;
  }
  const html = (await asset.text()).replaceAll(prerenderOrigin, url.origin);
  return new Response(html, asset);
}

function clientDownload(request: Request, env: Env) {
  const origin = env.BETTER_AUTH_URL ?? new URL(request.url).origin;
  const mac = new URL(request.url).pathname === "/client.command";
  const finish = mac
    ? `open ${origin}/dashboard`
    : `printf 'Open ${origin}/dashboard to add this computer to your account.\\n'`;
  return new Response(
    `#!/usr/bin/env bash\nset -e\ncurl -fsSL ${origin}/install.sh | bash\n${finish}\n`,
    {
      headers: {
        "Content-Type": "text/plain",
        "Content-Disposition": `attachment; filename=hither.${mac ? "command" : "sh"}`,
        "Cache-Control": "no-store",
      },
    }
  );
}
/** Errors reach the router's `onError`, which logs 500s and keeps details. */
async function authenticatedConsole(request: Request, env: Env) {
  if (!authConfigured(env)) {
    throw new ApiError("sign_in_unavailable", 503);
  }
  const session = await createAuth(env).api.getSession({
    headers: request.headers,
  });
  if (!session) {
    throw new ApiError("sign_in_required", 401);
  }
  return privateResponse(await consoleRoute(request, env, session.user.id));
}

// Pages that hold setup links, sign-in or account state stay out of search.
const unindexedPages = new Set([
  "/auth",
  "/claim",
  "/oauth/authorize",
  "/oauth/authorize/resume",
  "/connect",
  "/dashboard",
  "/install",
  "/setup",
]);

/** Markdown version of a public page, for agents that prefer it. */
function markdownAlternate(url: URL) {
  if (url.pathname === "/") {
    return "/index.md";
  }
  if (url.pathname === "/docs") {
    return "/docs/getting-started.md";
  }
  const guide = /^\/docs\/([a-z-]+)$/.exec(url.pathname)?.[1];
  return isGuideName(guide) ? `/docs/${guide}.md` : null;
}

function privateResponse(response: Response, request?: Request) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set(
    "Referrer-Policy",
    headers.get("Referrer-Policy") ?? "no-referrer"
  );
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Vary", "Accept");
  const url = request ? new URL(request.url) : null;
  const alternate = url && markdownAlternate(url);
  headers.set(
    "Link",
    [
      '</llms.txt>; rel="describedby"; type="text/plain"',
      `<${aiCatalogPath}>; rel="ai-catalog"; type="application/json"`,
      alternate && `<${alternate}>; rel="alternate"; type="text/markdown"`,
    ]
      .filter(Boolean)
      .join(", ")
  );
  // Routes match case-insensitively, so /Connect is the same page.
  if (url && unindexedPages.has(url.pathname.toLowerCase())) {
    headers.set("X-Robots-Tag", "noindex");
  }
  headers.set(
    "Content-Security-Policy",
    headers.get("Content-Security-Policy") ??
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

declare module "@tanstack/react-start" {
  interface Register {
    server: {
      requestContext: { env: Env; executionContext: ExecutionContext };
    };
  }
}
