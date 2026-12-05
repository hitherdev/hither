import { createCimdClientDiscovery } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import {
  extendOAuthProvider,
  getOAuthProviderApi,
} from "@better-auth/oauth-provider";
import type { OAuthOptions } from "@better-auth/oauth-provider";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, APIError } from "better-auth/api";
import { waitUntil } from "cloudflare:workers";
import { and, count, eq } from "drizzle-orm";
import { z } from "zod";

import { liveIdentityFor } from "../agents/lifecycle";
import { database } from "../db/client";
import {
  agents,
  oauthAgents,
  oauthClient,
  oauthRefreshToken,
} from "../db/schema";
import { metadataTransport, redirectAllowed, redirectMatches } from "./client";

export function oauthPlugins(env: Env, origin: string) {
  const checkCodeSubject: NonNullable<
    OAuthOptions<string[]>["customTokenResponseFields"]
  > = async ({ grantType, user, verificationValue }) => {
    if (grantType === "authorization_code" && user && verificationValue) {
      await requireLiveSubject(env, user.id, verificationValue.query.client_id);
    }
    return {};
  };
  const options = {
    customTokenResponseFields: checkCodeSubject,
    loginPage: "/oauth/authorize",
    consentPage: "/oauth/authorize",
    resource: `${origin}/mcp`,
    cachedResources: new Set([`${origin}/mcp`]),
    scopes: ["mcp", "offline_access"],
    clientRegistrationDefaultScopes: ["mcp", "offline_access"],
    grantTypes: ["authorization_code", "refresh_token"] as (
      | "authorization_code"
      | "refresh_token"
    )[],
    disableJwtPlugin: true,
    accessTokenExpiresIn: 3600,
    refreshTokenReuseInterval: 0,
    prefix: { opaqueAccessToken: "hither_at_", refreshToken: "hither_rt_" },
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    allowPublicClientPrelogin: true,
    allowInsecureRedirectUri: (url: URL) =>
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
    validateRedirectUri: (uri: string, registered: readonly string[]) =>
      registered.some((value) => redirectMatches(value, uri)),
  };
  const provider = mcp(options);
  const local = {
    id: "hither-oauth",
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            ctx.path === "/oauth2/token" &&
            z
              .object({ grant_type: z.literal("refresh_token") })
              .safeParse(ctx.body).success,
          handler: createAuthMiddleware(async (ctx) => {
            const input = z
              .object({ refresh_token: z.string() })
              .parse(ctx.body);
            const providerApi = getOAuthProviderApi(ctx, provider.options);
            const tokenHash = await providerApi.hashToken(
              input.refresh_token.replace(/^hither_rt_/, ""),
              "refresh_token"
            );
            const db = database(env);
            const token = await db
              .select()
              .from(oauthRefreshToken)
              .where(eq(oauthRefreshToken.token, tokenHash))
              .get();
            if (!token) {
              return;
            }
            await requireLiveSubject(env, token.userId, token.clientId);
          }),
        },
        {
          matcher: (ctx: { path?: string }) => ctx.path === "/oauth2/register",
          handler: createAuthMiddleware(async (ctx) => {
            // A client that omits the method registers as public. RFC 7591's
            // client_secret_basic default would issue a secret MCP clients
            // never send. Any method Better Auth supports is accepted, and
            // Better Auth checks the secret or signature at the token endpoint.
            const input = z
              .looseObject({
                token_endpoint_auth_method: z.string().default("none"),
                redirect_uris: z.array(z.string()).min(1),
              })
              .safeParse(ctx.body);
            if (!input.success) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_client_metadata",
              });
            }
            if (!input.data.redirect_uris.every(redirectAllowed)) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_redirect_uri",
              });
            }
            await refuseAtCapacity(env);
            return { context: { body: input.data } };
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
  return [provider, cimdPlugin(origin), local] as const;
}

// Better Auth is rebuilt for each request's D1 session, but CIMD keeps document
// freshness, validators and fetch budgets in its resolver's closure. One per
// origin lets a document be fetched about hourly per isolate. Requests share an
// in-flight fetch, so each caller keeps it alive past its own cancellation.
const cimdPlugins = new Map<string, BetterAuthPlugin>();
function cimdPlugin(origin: string) {
  const existing = cimdPlugins.get(origin);
  if (existing) {
    return existing;
  }
  const discovery = createCimdClientDiscovery({
    metadataProfile: "mcp-2026-07-28",
    fetchClientMetadataResource: metadataTransport(origin),
  });
  const clientDiscovery = {
    ...discovery,
    resolve: async (...args: Parameters<typeof discovery.resolve>) => {
      const resolution = Promise.resolve(discovery.resolve(...args));
      waitUntil(resolution.catch(() => null));
      return await resolution;
    },
  };
  const plugin = {
    id: "cimd",
    init(ctx) {
      extendOAuthProvider(ctx, { clientDiscovery });
    },
  } satisfies BetterAuthPlugin;
  cimdPlugins.set(origin, plugin);
  return plugin;
}

// Anyone may register a client, so the table has a ceiling. The
// oauth_client_capacity trigger enforces it atomically, including for CIMD
// clients; this check only turns it into a clear error for registration.
const clientCapacity = 10_000;
async function refuseAtCapacity(env: Env) {
  const clients = await database(env)
    .select({ n: count() })
    .from(oauthClient)
    .get();
  if ((clients?.n ?? 0) >= clientCapacity) {
    throw new APIError("SERVICE_UNAVAILABLE", {
      error: "registration_capacity_reached",
    });
  }
}

async function requireLiveSubject(env: Env, userId: string, clientId: string) {
  const live = await database(env)
    .select({ id: agents.id })
    .from(oauthAgents)
    .innerJoin(agents, eq(agents.id, oauthAgents.agentId))
    .where(
      and(
        eq(oauthAgents.userId, userId),
        eq(oauthAgents.clientId, clientId),
        liveIdentityFor(env)
      )
    )
    .get();
  if (!live) {
    throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
  }
}
