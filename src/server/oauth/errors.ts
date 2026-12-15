import { ApiError } from "../../shared/api-error";
import { json } from "../http";

interface Explanation {
  title: string;
  description: string;
  stage: string;
}
const explanations = {
  turnstile_failed: {
    title: "Complete the verification to continue",
    description:
      "The verification expired or was not accepted. Return to the consent page and complete it again.",
    stage: "Anonymous verification",
  },
  turnstile_unavailable: {
    title: "Anonymous connections are unavailable",
    description:
      "Verification could not be completed. Sign in to connect your account, or start a fresh connection later.",
    stage: "Anonymous verification",
  },
  registration_capacity_reached: {
    title: "Client registration is full",
    description:
      "The service registration capacity was reached. Reuse an existing client ID or publish a public HTTPS client metadata document. The operator must review capacity before new registrations can be accepted.",
    stage: "Client registration capacity",
  },
  client_metadata_invalid: {
    title: "The client metadata was rejected",
    description:
      "The metadata must match its client ID and list valid redirects. This service supports token_endpoint_auth_method none, or private_key_jwt with jwks or a same-origin jwks_uri. Ask the client operator to correct its metadata.",
    stage: "Client metadata validation",
  },
  invalid_client_metadata: {
    title: "Client registration was rejected",
    description:
      "Register a client with a name, exact HTTPS or loopback HTTP redirect addresses, and a token_endpoint_auth_method this service supports.",
    stage: "Client registration",
  },
  browser_session_missing: {
    title: "We couldn't restore this connection",
    description:
      "This browser no longer has the connection request, often because cookies were cleared or it opened in another browser. Return to your client and start a fresh connection.",
    stage: "Browser session check",
  },
  consent_choice_missing: {
    title: "Your choice wasn't received",
    description:
      "Choose to allow or deny the connection on the approval page, then submit it again.",
    stage: "Approval form check",
  },
  browser_session_changed: {
    title: "The browser session doesn't match",
    description:
      "The browser has a different connection session from this window. Close older connection windows, return to your client and start Connect again.",
    stage: "Browser session check",
  },
  connection_request_expired: {
    title: "This connection request expired",
    description:
      "Connection requests last 10 minutes. This one has expired. Close this window, return to your client and start Connect again.",
    stage: "Connection request check",
  },
  connection_request_submitted: {
    title: "This connection request was already answered",
    description:
      "Each approval page can be submitted once. Return to your client and start a fresh connection if it didn't finish.",
    stage: "Connection request check",
  },
  sign_in_required: {
    title: "Sign in again to continue",
    description:
      "Your account sign-in could not be restored when you approved the connection. Sign in again in this browser, then return to the approval page.",
    stage: "Account sign-in check",
  },
  origin_required: {
    title: "We couldn't verify this approval came from Hither",
    description:
      "The browser did not send the expected origin for this approval. Close this window, return to your client and start Connect again. If it keeps happening, share the reference below.",
    stage: "Approval origin check",
  },
  invalid_client: {
    title: "The client's identity couldn't be verified",
    description:
      "We could not verify the connector's published client identity. Return to your client and choose its published identity when configuring the connector. If that is already selected, try again later.",
    stage: "Client identity check",
  },
  invalid_redirect_uri: {
    title: "The return address wasn't accepted",
    description:
      "The connector's return address does not match its published identity. Return to your client and start a fresh connection using its published identity.",
    stage: "Callback address check",
  },
  invalid_target: {
    title: "This link points to a different service",
    description:
      "The connector requested a different MCP service. Check that its server URL is this service's /mcp address, then start Connect again from your client.",
    stage: "Service address check",
  },
  rate_limited: {
    title: "Too many connection attempts",
    description:
      "This service's connection limit was reached. Wait before starting another attempt from your client. Repeatedly pressing Connect won't speed this up.",
    stage: "Connection request limit",
  },
  temporarily_unavailable: {
    title: "The connection service is temporarily unavailable",
    description:
      "The service could not finish this request. Return to your client and try a fresh connection later. If it keeps failing, share the reference below.",
    stage: "Connection service",
  },
  invalid_grant: {
    title: "The authorization code wasn't accepted",
    description:
      "The code is expired, already used, or does not match this client's verification details. Start a new connection from the client; do not reuse this code.",
    stage: "Authorization code exchange",
  },
  unsupported_grant_type: {
    title: "This authorization method isn't supported",
    description:
      "This service accepts authorization-code exchange with S256 PKCE and rotating refresh tokens. Use a client supporting those methods.",
    stage: "Authorization code exchange",
  },
  account_session_unavailable: {
    title: "We couldn't check your sign-in",
    description:
      "The service couldn't look up your account session. Try a fresh connection from your client later. If it keeps failing, share the reference below.",
    stage: "Account session lookup",
  },
  machine_limit_changed: {
    title: "A machine's limit changed",
    description:
      "Someone at the machine changed what this account may give other agents while you were choosing. Return to your client and start Connect again to see the current limit.",
    stage: "Machine access check",
  },
  exceeds_machine_limit: {
    title: "That access needs approval on the machine",
    description:
      "You chose more than the machine lets this account give other agents. Connect with less, or ask someone at the machine to approve it there.",
    stage: "Machine access check",
  },
  machine_not_shared: {
    title: "That machine isn't available to share",
    description:
      "This account can't connect other agents to that machine. Someone at the machine needs to allow it, or set up this agent there.",
    stage: "Machine access check",
  },
  invalid_machine_selection: {
    title: "Choose some access for each machine",
    description:
      "Each machine you check needs at least one kind of access. Return to the approval page and choose again.",
    stage: "Machine access check",
  },
  invalid_request: {
    title: "The connection request couldn't be accepted",
    description:
      "The service could not validate this request. Return to your client and start a fresh connection. If it keeps failing, share the reference below.",
    stage: "Request validation",
  },
} satisfies Record<string, Explanation>;
export type OAuthReason = keyof typeof explanations;

export class OAuthError extends ApiError {
  readonly reason: OAuthReason;
  constructor(reason: OAuthReason, code = "invalid_request", status = 400) {
    super(code, status);
    this.name = "OAuthError";
    this.reason = reason;
  }
}

/** Better Auth's OAuth error codes that have their own explanation. */
export function providerFailure(code: unknown, status: number) {
  const reason =
    typeof code === "string" && Object.hasOwn(explanations, code)
      ? (code as OAuthReason)
      : "invalid_request";
  return new OAuthError(
    reason,
    typeof code === "string" ? code : reason,
    status
  );
}

function explanationFor(error: unknown) {
  if (error instanceof OAuthError) {
    return error.reason;
  }
  if (error instanceof ApiError && error.status === 429) {
    return "rate_limited";
  }
  if (error instanceof ApiError && Object.hasOwn(explanations, error.message)) {
    return error.message as OAuthReason;
  }
  return "temporarily_unavailable";
}

const actions = new Map([
  ["/oauth/authorize", "consent"],
  ["/oauth/authorize/resume", "resume"],
  ["/api/auth/oauth2/authorize", "authorize"],
  ["/api/auth/oauth2/token", "token_exchange"],
  ["/api/auth/oauth2/register", "client_registration"],
  ["/api/auth/oauth2/revoke", "revocation"],
]);

export function oauthFailure(request: Request, error: unknown) {
  const reason = explanationFor(error);
  const explanation = explanations[reason];
  const reference = crypto.randomUUID();
  const status = error instanceof ApiError ? error.status : 503;
  const code =
    error instanceof ApiError ? error.message : "temporarily_unavailable";
  // Never include headers, URLs, bodies, account details or raw exception messages.
  console.warn(
    JSON.stringify({
      event: "oauth_failed",
      action: actions.get(new URL(request.url).pathname) ?? "discovery",
      reference,
      reason,
      stage: explanation.stage,
      status,
    })
  );
  return json(
    {
      error: code,
      error_description: explanation.description,
      reason,
      reference,
      title: explanation.title,
      stage: explanation.stage,
    },
    status
  );
}

export function oauthCheckpoint(
  stage:
    | "authorization_started"
    | "consent_approved"
    | "credentials_issued"
    | "client_registered"
    | "connection_revoked"
) {
  console.info(JSON.stringify({ event: "oauth_stage_completed", stage }));
}
