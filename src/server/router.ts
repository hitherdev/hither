import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

import { ApiError } from "../shared/api-error";
import {
  emailSetupLinkRoute,
  listDevicesRoute,
  invokeRoute,
  listOperationsRoute,
} from "./agents/access";
import { claimAgentRoute, viewAgentClaim } from "./agents/claim";
import { productEventRoute } from "./analytics/browser";
import { bulkRoute } from "./bulk/storage";
import {
  createConnection,
  connectionStatus,
  connectionView,
  cancelConnection,
  guestPermissions,
} from "./connections/connect";
import {
  requestExtensionRoute,
  listExtensions,
  decideExtensionRoute,
} from "./connections/extensions";
import {
  inspectPairing,
  registerDevice,
  grantDevice,
  denyPairing,
} from "./connections/pairing";
import { inspectEnrollment, confirmEnrollment } from "./console/devices";
import {
  connectDevice,
  deviceConnections,
  deviceSettingsRoute,
  deviceSharing,
  changeDevicePermissions,
  sessionPolicies,
  revokeDeviceConnection,
  revokeDevice,
} from "./device-routes";
import { failure, json, rejectCredentialQuery } from "./http";
import { installerResponse } from "./installers";
import { queueRoute, jobRoute } from "./jobs/queue";
import { resolveOperationRoute } from "./jobs/resolution";
import { waitJobRoute } from "./jobs/wait";
import { mcpRoute } from "./mcp";
import { oauthDiscovery, oauthRoute } from "./oauth/oauth";
import { releaseRoute } from "./releases";
import { tunnelProbe } from "./tunnel-probe";

export type RoutingContext = Context<{ Bindings: Env }>;
export interface PageRoutes {
  before: (c: RoutingContext) => Promise<Response | null>;
  client: (c: RoutingContext) => Response;
  console: (c: RoutingContext) => Promise<Response>;
  auth: (c: RoutingContext) => Promise<Response>;
  complete: (request: Request) => Promise<void>;
  fallback: (c: RoutingContext) => Promise<Response>;
}
function backend(handler: (request: Request, env: Env) => Promise<Response>) {
  return async (c: RoutingContext) => await handler(c.req.raw, c.env);
}

export function createRouter(pages?: PageRoutes) {
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => {
    const request = c.req.raw;
    const message = error instanceof Error ? error.message : "internal_error";
    if (error instanceof z.ZodError) {
      return failure("invalid_input", 400);
    }
    if (error instanceof ApiError) {
      const response = json(
        { error: error.message, ...error.details },
        error.status
      );
      if (error.status === 401 && new URL(request.url).pathname === "/mcp") {
        response.headers.set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${new URL(request.url).origin}/.well-known/oauth-protected-resource/mcp", scope="mcp"`
        );
      }
      return response;
    }
    console.error("request_failed", {
      path: new URL(request.url).pathname,
      error: message,
    });
    return failure("internal_error", 500);
  });
  app.use("*", async (c, next) => {
    rejectCredentialQuery(c.req.raw);
    // Hono middleware must await downstream work before draining the body.
    // oxlint-disable-next-line node/callback-return
    await next();
    return await pages?.complete(c.req.raw);
  });
  app.use("*", async (c, next) => {
    const release = await releaseRoute(c.req.raw, c.env);
    if (release) {
      return release;
    }
    if (pages) {
      const response = await pages.before(c);
      if (response) {
        return response;
      }
    }

    return await next();
  });
  // Before the pages' /api/auth/* catch-all: Hono takes the first match.
  // Expose the protocol, not provider management APIs whose default privileges
  // allow a signed-in session to create confidential clients.
  app.on(
    "ALL",
    [
      "/api/auth/oauth2/authorize",
      "/api/auth/oauth2/token",
      "/api/auth/oauth2/register",
      "/api/auth/oauth2/revoke",
      "/api/auth/oauth2/introspect",
      "/api/auth/oauth2/userinfo",
      "/api/auth/oauth2/end-session",
      "/api/auth/oauth2/end-session/confirm",
    ],
    backend(oauthRoute)
  );
  app.on(
    "ALL",
    ["/api/auth/oauth2/*", "/api/auth/admin/oauth2/*"],
    backend(async () => failure("not_found", 404))
  );
  if (pages) {
    // Pages own these, ahead of the backend's own /oauth/authorize handlers
    // and the /api/* asset catch-all below.
    app.on(
      "ALL",
      [
        "/oauth/authorize",
        "/oauth/authorize/resume",
        "/api/agent-claims/confirm",
      ],
      async (c) => await pages.fallback(c)
    );
    app.all("/client.command", (c) => pages.client(c));
    app.all("/client.sh", (c) => pages.client(c));
    app.all("/api/console*", async (c) => await pages.console(c));
    app.all("/api/auth/*", async (c) => await pages.auth(c));
  }
  // Hono otherwise dispatches HEAD through GET handlers; these endpoints returned 404.
  app.use("*", async (c, next) => {
    if (
      c.req.method === "HEAD" &&
      (c.req.path.startsWith("/api/") ||
        ["/health", "/mcp", "/.well-known/openai-apps-challenge"].includes(
          c.req.path
        ))
    ) {
      return await publicAsset(c);
    }
    return await next();
  });
  app.get(
    "/api/connections/:id",
    async (c) => await connectionStatus(c.req.raw, c.env, c.req.param("id"))
  );
  app.get("/.well-known/openai-apps-challenge", backend(openaiChallenge));
  app.post("/api/enrollment/inspect", backend(inspectEnrollment));
  app.post("/api/enrollment/confirm", backend(confirmEnrollment));
  app.post("/api/connect/request", backend(createConnection));
  app.post("/api/connect/email", backend(emailSetupLinkRoute));
  app.post(
    "/api/connections/request-extension",
    backend(requestExtensionRoute)
  );
  app.post("/api/device/extensions", backend(listExtensions));
  app.post("/api/device/extensions/decide", backend(decideExtensionRoute));
  app.post("/api/agents/claim", backend(claimAgentRoute));
  app.post("/api/agent-claims/view", backend(viewAgentClaim));
  app.post("/api/connect/view", backend(connectionView));
  app.post("/api/connect/cancel", backend(cancelConnection));
  app.post("/api/connect/permissions", backend(guestPermissions));
  app.get("/api/admin/tunnel-probe", backend(tunnelProbe));
  app.post("/api/admin/tunnel-probe", backend(tunnelProbe));
  app.post("/mcp", backend(mcpRoute));
  app.get("/mcp", backend(mcpRoute));
  app.delete("/mcp", backend(mcpRoute));
  app.post("/api/pairings/deny", backend(denyPairing));
  app.post("/api/pairings/inspect", backend(inspectPairing));
  app.post("/api/devices/register", backend(registerDevice));
  app.post("/api/devices/grant", backend(grantDevice));
  app.get("/api/devices", backend(listDevicesRoute));
  app.get("/api/device/connect", backend(connectDevice));
  app.post("/api/device/revoke", backend(revokeDevice));
  app.post("/api/device/connections", backend(deviceConnections));
  app.post("/api/device/settings", backend(deviceSettingsRoute));
  app.post("/api/device/sharing", backend(deviceSharing));
  app.post(
    "/api/device/connections/permissions",
    backend(changeDevicePermissions)
  );
  app.post("/api/device/session-policies", backend(sessionPolicies));
  app.post("/api/device/connections/revoke", backend(revokeDeviceConnection));
  app.post("/api/invoke", backend(invokeRoute));
  app.post("/api/operations/resolve", backend(resolveOperationRoute));
  app.post("/api/jobs", backend(queueRoute));
  app.post("/api/jobs/status", backend(jobRoute));
  app.post("/api/jobs/wait", backend(waitJobRoute));
  app.post("/api/jobs/cancel", backend(jobRoute));
  app.get("/api/bulk", backend(bulkRoute));
  app.put("/api/bulk", backend(bulkRoute));
  app.post("/api/bulk", backend(bulkRoute));
  app.get("/api/operations", backend(listOperationsRoute));
  app.post("/api/product-events", backend(productEventRoute));
  app.get("/oauth/authorize", backend(oauthRoute));
  app.post("/oauth/authorize", backend(oauthRoute));
  app.get("/oauth/authorize/resume", backend(oauthRoute));
  // Redirect origin-level discovery to the documents for the actual resource
  // and issuer. Clients validate those identifiers against their scoped URLs.
  const oauthResource = "/.well-known/oauth-protected-resource";
  const oauthIssuer = "/.well-known/oauth-authorization-server";
  app.get(oauthResource, (c) => c.redirect(`${oauthResource}/mcp`, 308));
  app.get(oauthIssuer, (c) => c.redirect(`${oauthIssuer}/api/auth`, 308));
  app.get(`${oauthResource}/mcp`, backend(oauthDiscovery));
  app.get(`${oauthIssuer}/api/auth`, backend(oauthDiscovery));
  app.get("/health", () => json({ ok: true, service: "hither" }));
  app.on(
    "ALL",
    [
      "/api/*",
      "/.well-known/openai-apps-challenge",
      "/health",
      "/mcp",
      "/install.sh",
      "/install.ps1",
    ],
    async (c) => await publicAsset(c)
  );
  app.notFound(async (c) => {
    if (pages) {
      return await pages.fallback(c);
    }
    return await publicAsset(c);
  });
  return app;
}
async function openaiChallenge(_request: Request, env: Env): Promise<Response> {
  if (!env.OPENAI_APPS_CHALLENGE) {
    return new Response(null, { status: 404 });
  }
  return new Response(env.OPENAI_APPS_CHALLENGE, {
    headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
  });
}

async function publicAsset(c: RoutingContext): Promise<Response> {
  if (c.req.method !== "GET") {
    return failure("not_found", 404);
  }
  return (
    (await installerResponse(c.req.raw, c.env)) ??
    (await c.env.ASSETS.fetch(c.req.raw))
  );
}
