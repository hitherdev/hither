import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { serializeSignedCookie } from "better-call";
import { eq, lte } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { clientLabel } from "../../shared/product-events";
import { createAuth } from "../account-auth";
import { track } from "../analytics/analytics";
import {
  checkSelections,
  grantMachines,
  machineChoices,
  machineSelections,
} from "../connections/sharing";
import type { MachineSelection } from "../connections/sharing";
import {
  consentSubmissionMs,
  discoveryTtlSeconds,
} from "../connections/timings";
import { database } from "../db/client";
import { authVerification, oauthClient } from "../db/schema";
import { hash, json } from "../http";
import { createGuestSession, ensureOAuthAgent } from "./account";
import type { OAuthAccount } from "./account";
import { oauthForm } from "./body";
import {
  OAuthError,
  oauthCheckpoint,
  oauthFailure,
  providerFailure,
} from "./errors";
import { verifyTurnstile } from "./turnstile";

function browserQuery(request: Request) {
  return (
    request.headers
      .get("Cookie")
      ?.split(";")
      .map((p) => p.trim())
      .find((p) => p.startsWith("hither_oauth="))
      ?.slice(13) ?? ""
  );
}
/** The signed request this browser was shown, kept in a short-lived cookie. */
function rememberedQuery(request: Request) {
  const query = browserQuery(request);
  if (!query) {
    throw new OAuthError("browser_session_missing");
  }
  return query;
}

const consentDecisions = z.enum(["allow", "deny", "anonymous"]);
type ConsentDecision = z.infer<typeof consentDecisions>;
function consentDecision(value: unknown, account: OAuthAccount | null) {
  const decision = consentDecisions.safeParse(value);
  if (!decision.success) {
    throw new OAuthError("consent_choice_missing");
  }
  if (decision.data === "allow" && !account) {
    throw new OAuthError("sign_in_required", "sign_in_required", 401);
  }
  return decision.data;
}

async function consentDetails(query: string, env: Env) {
  if (!(await verifyOAuthQueryParams(query, env.BETTER_AUTH_SECRET!))) {
    throw new OAuthError("connection_request_expired");
  }
  const params = new URLSearchParams(query);
  const client = await database(env)
    .select()
    .from(oauthClient)
    .where(eq(oauthClient.clientId, params.get("client_id") ?? ""))
    .get();
  if (!client) {
    throw new OAuthError("client_metadata_invalid");
  }
  return { params, client };
}
async function showConsent(
  request: Request,
  env: Env,
  account: OAuthAccount | null
) {
  const url = new URL(request.url);
  const query = url.searchParams.has("sig")
    ? url.searchParams.toString()
    : rememberedQuery(request);
  const { params, client } = await consentDetails(query, env);
  const requestBinding = await hash(query);
  track(env, [
    {
      purpose: "oauth",
      id: requestBinding,
      data: {
        event: "oauth_consent_viewed",
        client: clientLabel(client.name),
        has_account: account !== null,
      },
    },
  ]);
  const result = json({
    requestId: query,
    account,
    clientName: client.name ?? "MCP client",
    clientId: client.clientId,
    redirectUri: params.get("redirect_uri"),
    turnstileSiteKey: env.TURNSTILE_SECRET_KEY
      ? (env.TURNSTILE_SITE_KEY ?? null)
      : null,
    requestBinding,
    machines: account
      ? await machineChoices(env, account.id, client.clientId)
      : [],
  });
  result.headers.set(
    "Set-Cookie",
    `hither_oauth=${query}; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=600`
  );
  return result;
}
async function approve(
  request: Request,
  env: Env,
  account: OAuthAccount | null
) {
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new ApiError("origin_required", 403);
  }
  const input = await oauthForm(request);
  const query = rememberedQuery(request);
  if (input.get("request_id") !== query) {
    throw new OAuthError("browser_session_changed");
  }
  const { params, client } = await consentDetails(query, env);
  const decision = consentDecision(input.get("decision"), account);
  const submission = `oauth-consent:${await hash(query)}`;
  await refuseSubmitted(env, submission);
  if (decision === "anonymous") {
    await verifyTurnstile(request, env, input, await hash(query));
  }
  // Checked before the answer is recorded, so a refused choice can be redone.
  const machines =
    decision === "allow" && account
      ? await checkSelections(env, account.id, formSelections(input))
      : [];
  await markSubmitted(env, submission);
  const headers = new Headers(request.headers);
  const agentId = await approveSubject(env, decision, client, headers, account);
  const result = await createAuth(env).api.oauth2Consent({
    headers,
    body: {
      accept: decision !== "deny",
      oauth_query: query,
      // Grant what the signed request asked for; Better Auth refuses more.
      scope: params.get("scope") ?? "mcp",
    },
  });
  // Machine access follows the app's sign-in, never a cancelled one.
  if (account && agentId) {
    await grantMachines(env, account.id, agentId, machines);
  }
  oauthCheckpoint("consent_approved");
  track(env, [
    {
      purpose: "oauth",
      id: await hash(query),
      data: {
        event: "oauth_consent_decided",
        decision,
        client: clientLabel(client.name),
      },
    },
  ]);
  return new Response(null, {
    status: 303,
    headers: { Location: result.url, "Cache-Control": "no-store" },
  });
}

// A signed consent request stays valid for ten minutes, so each one is
// answered once. Otherwise a resubmitted form mints another code and, for a
// guest, another identity.
async function refuseSubmitted(env: Env, submission: string) {
  const row = await database(env)
    .select({ id: authVerification.id })
    .from(authVerification)
    .where(eq(authVerification.id, submission))
    .get();
  if (row) {
    throw new OAuthError("connection_request_submitted");
  }
}
async function markSubmitted(env: Env, submission: string) {
  const now = new Date();
  const inserted = await database(env)
    .insert(authVerification)
    .values({
      id: submission,
      identifier: submission,
      value: "submitted",
      expiresAt: new Date(now.getTime() + consentSubmissionMs),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: authVerification.id })
    .get();
  if (!inserted) {
    throw new OAuthError("connection_request_submitted");
  }
}
export async function oauthRoute(
  request: Request,
  env: Env,
  account: OAuthAccount | null = null
): Promise<Response> {
  try {
    const limited = await limitOAuth(request, env);
    return limited ?? (await routeOAuth(request, env, account));
  } catch (error) {
    return oauthFailure(
      request,
      isAPIError(error)
        ? providerFailure(error.body?.error, error.statusCode)
        : error
    );
  }
}

const discoveryDocument = z.object({
  body: z.string(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.number(),
});
const discoveryDocuments = new Map<string, z.infer<typeof discoveryDocument>>();

async function readDiscoveryDocument(cache: Cache, url: string) {
  const response = await cache.match(url);
  if (!response) {
    return;
  }
  const document = discoveryDocument.safeParse(
    await response.json().catch(() => null)
  );
  if (document.success && document.data.expiresAt > Date.now()) {
    return document.data;
  }
}

export async function oauthDiscovery(request: Request, env: Env) {
  if (request.method !== "GET") {
    return await oauthRoute(request, env);
  }
  const { origin, pathname } = new URL(request.url);
  const key = origin + pathname;
  const cached = discoveryDocuments.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return new Response(cached.body, { headers: cached.headers });
  }

  // The project's shared DOM types omit Cloudflare's default cache.
  const cache = (caches as CacheStorage & { readonly default: Cache }).default;
  let document = await readDiscoveryDocument(cache, key);
  if (!document) {
    const response = await oauthRoute(request, env);
    if (
      response.status !== 200 ||
      response.headers.has("Vary") ||
      response.headers.has("Set-Cookie")
    ) {
      return response;
    }
    const headers = new Headers(response.headers);
    if (!headers.has("Cache-Control")) {
      headers.set("Cache-Control", "public, max-age=15");
    }
    document = {
      body: await response.text(),
      headers: Object.fromEntries(headers),
      expiresAt: Date.now() + discoveryTtlSeconds * 1000,
    };
    // Preserve the client headers inside the cached body. Cloudflare uses
    // the outer Cache-Control for the shared copy.
    await cache.put(
      key,
      Response.json(document, {
        headers: { "Cache-Control": `public, max-age=${discoveryTtlSeconds}` },
      })
    );
  }
  discoveryDocuments.set(key, document);
  return new Response(document.body, { headers: document.headers });
}

/** `/oauth/authorize` is our consent page; Better Auth owns everything else. */
async function routeOAuth(
  request: Request,
  env: Env,
  account: OAuthAccount | null
) {
  const url = new URL(request.url);
  if (url.pathname === "/oauth/authorize/resume") {
    return new Response(null, {
      status: 303,
      headers: { Location: `/oauth/authorize?${rememberedQuery(request)}` },
    });
  }
  if (url.pathname === "/oauth/authorize") {
    return request.method === "POST"
      ? await approve(request, env, account)
      : await showConsent(request, env, account);
  }
  return await providerRoute(request, env, url);
}

async function providerRoute(request: Request, env: Env, url: URL) {
  // Every agent gets a refresh token, and no request widens its scope by
  // leaving scope out (better-auth#12194).
  if (url.pathname === authorizePath) {
    url.searchParams.set("scope", "mcp offline_access");
  }
  const response = await createAuth(env).handler(new Request(url, request));
  if (response.status < 400) {
    return await authorizationRedirect(request, response);
  }
  const body = z
    .object({ error: z.string() })
    .safeParse(await response.clone().json());
  return oauthFailure(
    request,
    providerFailure(body.success ? body.data.error : null, response.status)
  );
}

export async function cleanupOAuth(env: Env) {
  await database(env)
    .delete(authVerification)
    .where(lte(authVerification.expiresAt, new Date()));
}

async function approveSubject(
  env: Env,
  decision: ConsentDecision,
  client: typeof oauthClient.$inferSelect,
  headers: Headers,
  account: OAuthAccount | null
) {
  const name = client.name ?? "MCP client";
  if (decision === "anonymous") {
    const { user, session, context } = await createGuestSession(env);
    const cookie = await serializeSignedCookie(
      context.authCookies.sessionToken.name,
      session.token,
      context.secret,
      context.authCookies.sessionToken.attributes
    );
    headers.set("Cookie", cookie.split(";")[0] ?? "");
    await ensureOAuthAgent(env, user.id, client.clientId, name, true);
  } else if (decision === "allow" && account) {
    return await ensureOAuthAgent(
      env,
      account.id,
      client.clientId,
      name,
      false
    );
  }
  return null;
}

/**
 * The machines checked on the Connect screen. Each field has its own name,
 * like `read:<machine>` or `server:<machine>:<server>`, so a plain form works.
 */
function formSelections(input: URLSearchParams): MachineSelection[] {
  const keys = [...input.keys()];
  const selections = keys
    .filter((key) => key.startsWith("machine:"))
    .map((key) => {
      const id = key.slice("machine:".length);
      const server = `server:${id}:`;
      return {
        deviceId: id,
        revision: Number(input.get(`revision:${id}`)),
        permissions: {
          read: input.get(`read:${id}`) ?? "off",
          write: input.get(`write:${id}`) ?? "off",
          terminal: input.get(`terminal:${id}`) ?? "off",
          browser: input.has(`browser:${id}`),
          desktop: input.has(`desktop:${id}`),
          mcp: input.has(`mcp:${id}`),
        },
        mcpServers: keys
          .filter((name) => name.startsWith(server))
          .map((name) => name.slice(server.length)),
      };
    });
  const parsed = machineSelections.safeParse(selections);
  if (!parsed.success) {
    throw new OAuthError("invalid_machine_selection");
  }
  return parsed.data;
}

const authorizePath = "/api/auth/oauth2/authorize";

async function limitOAuth(request: Request, env: Env) {
  const { pathname } = new URL(request.url);
  if (
    !pathname.startsWith("/oauth/") &&
    !pathname.startsWith("/api/auth/oauth2/")
  ) {
    return null;
  }
  const key = await hash(request.headers.get("CF-Connecting-IP") ?? "local");
  const { success } = await env.OAUTH_RATE_LIMIT.limit({ key });
  if (success) {
    return null;
  }
  const response = oauthFailure(
    request,
    new ApiError("connection_rate_limited", 429)
  );
  response.headers.set("Retry-After", "60");
  return response;
}

async function authorizationRedirect(request: Request, response: Response) {
  const location = await redirectTarget(request, response);
  if (!location) {
    return response;
  }
  // Better Auth sends requests it can't redirect safely, such as an
  // unregistered callback, to its own error page. Show ours instead.
  const target = new URL(location, request.url);
  if (target.pathname === "/api/auth/error") {
    const code = target.searchParams.get("error");
    return oauthFailure(
      request,
      providerFailure(
        code === "invalid_redirect" ? "invalid_redirect_uri" : code,
        400
      )
    );
  }
  if (response.headers.has("Location")) {
    return response;
  }
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
}

/** Better Auth answers authorize with a Location header or a JSON redirect. */
async function redirectTarget(request: Request, response: Response) {
  const header = response.headers.get("Location");
  if (header) {
    return header;
  }
  if (
    new URL(request.url).pathname !== authorizePath ||
    response.status !== 200
  ) {
    return null;
  }
  const redirect = z
    .object({ redirect: z.literal(true), url: z.string() })
    .safeParse(await response.clone().json());
  return redirect.success ? redirect.data.url : null;
}
