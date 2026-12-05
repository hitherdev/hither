import { HitherError } from "./error.js";

export interface OAuthStart {
  authorizationUrl: string;
  clientId: string;
  redirectUri: string;
  resource: string;
  state: string;
  verifier: string;
}
export interface OAuthCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}
function randomOAuthValue() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}
async function oauthRequest(url: string, body: URLSearchParams | string) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type":
        typeof body === "string"
          ? "application/json"
          : "application/x-www-form-urlencoded",
    },
    body,
    redirect: "error",
  });
  const value: unknown = await response.json();
  if (!value || typeof value !== "object") {
    throw new Error("invalid_oauth_response");
  }
  if (!response.ok) {
    throw new HitherError(
      "error" in value && typeof value.error === "string"
        ? value.error
        : "oauth_request_failed",
      response.status
    );
  }
  return value as Record<string, unknown>;
}

async function verifyOAuthServer(origin: string) {
  const response = await fetch(
    `${origin}/.well-known/oauth-authorization-server`,
    { redirect: "error" }
  );
  const value: unknown = await response.json();
  if (!response.ok || !value || typeof value !== "object") {
    throw new Error("invalid_oauth_server");
  }
  const metadata = value as Record<string, unknown>;
  if (
    metadata.issuer !== origin ||
    metadata.authorization_endpoint !== `${origin}/oauth/authorize` ||
    metadata.token_endpoint !== `${origin}/oauth/token`
  ) {
    throw new Error("invalid_oauth_server");
  }
  if (
    !Array.isArray(metadata.code_challenge_methods_supported) ||
    !metadata.code_challenge_methods_supported.includes("S256")
  ) {
    throw new Error("oauth_pkce_required");
  }
}

/** Keep the returned state private; share only authorizationUrl with the user. */
export async function startOAuthConnection(options: {
  url: string;
  redirectUri: string;
  clientName: string;
  clientId?: string;
}): Promise<OAuthStart> {
  const { origin } = new URL(options.url);
  if (new URL(origin).protocol !== "https:") {
    throw new Error("oauth_requires_https");
  }
  await verifyOAuthServer(origin);
  let { clientId } = options;
  if (!clientId) {
    const registered = await oauthRequest(
      `${origin}/oauth/register`,
      JSON.stringify({
        client_name: options.clientName,
        redirect_uris: [options.redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      })
    );
    if (typeof registered.client_id !== "string") {
      throw new TypeError("invalid_oauth_registration");
    }
    clientId = registered.client_id;
  }
  const verifier = randomOAuthValue();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  const challenge = btoa(String.fromCodePoint(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const state = randomOAuthValue();
  const resource = `${origin}/mcp`;
  const parameters = new URLSearchParams({
    client_id: clientId,
    redirect_uri: options.redirectUri,
    resource,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    scope: "mcp",
  });
  return {
    authorizationUrl: `${origin}/oauth/authorize?${parameters}`,
    clientId,
    redirectUri: options.redirectUri,
    resource,
    state,
    verifier,
  };
}

function credentials(value: Record<string, unknown>): OAuthCredentials {
  if (
    typeof value.access_token !== "string" ||
    typeof value.refresh_token !== "string" ||
    typeof value.expires_in !== "number" ||
    value.expires_in <= 0 ||
    value.token_type !== "Bearer"
  ) {
    throw new Error("invalid_oauth_credentials");
  }
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token,
    expiresAt: Date.now() + value.expires_in * 1000,
  };
}

export async function completeOAuthConnection(
  pending: OAuthStart,
  callbackUrl: string
): Promise<OAuthCredentials> {
  const callback = new URL(callbackUrl);
  for (const key of ["code", "state", "iss", "error"]) {
    if (callback.searchParams.getAll(key).length > 1) {
      throw new Error("invalid_oauth_callback");
    }
  }
  const expected = new URL(pending.redirectUri);
  const issuer = new URL(pending.resource).origin;
  if (
    callback.origin !== expected.origin ||
    callback.pathname !== expected.pathname ||
    callback.searchParams.get("state") !== pending.state ||
    callback.searchParams.get("iss") !== issuer
  ) {
    throw new Error("invalid_oauth_callback");
  }
  if (callback.searchParams.has("error")) {
    throw new Error("oauth_authorization_denied");
  }
  const code = callback.searchParams.get("code");
  if (!code) {
    throw new Error("oauth_code_missing");
  }
  return credentials(
    await oauthRequest(
      `${issuer}/oauth/token`,
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: pending.clientId,
        redirect_uri: pending.redirectUri,
        resource: pending.resource,
        code,
        code_verifier: pending.verifier,
      })
    )
  );
}

/** Serialize refreshes and persist the replacement before using it. No retries. */
export async function refreshOAuthConnection(
  connection: Pick<OAuthStart, "clientId" | "resource">,
  refreshToken: string
): Promise<OAuthCredentials> {
  return credentials(
    await oauthRequest(
      `${new URL(connection.resource).origin}/oauth/token`,
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: connection.clientId,
        resource: connection.resource,
        refresh_token: refreshToken,
      })
    )
  );
}
