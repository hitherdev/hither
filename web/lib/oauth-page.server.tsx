import { z } from "zod";

import { oauthConsent } from "../../src/server/oauth/consent";
import { OAuthError, oauthFailure } from "../../src/server/oauth/errors";
import { oauthRoute } from "../../src/server/oauth/oauth";
import { consentLabel } from "../../src/shared/consent-label";
import { SetupMessage } from "../components/connection-setup";
import { OAuthConsentPage } from "../components/oauth-consent";
import { proseLink } from "../components/site-chrome";
import { authConfigured, createAuth } from "./auth.server";
import { consentArmScript } from "./consent-script";
import { privatePage } from "./private-page";

export async function oauthPage(
  request: Request,
  env: Env,
  mode: "authorize" | "resume" = "authorize"
): Promise<Response> {
  let result: Response;
  try {
    const account = mode === "resume" ? null : await oauthAccount(request, env);
    result = await oauthRoute(request, env, account);
  } catch {
    result = oauthFailure(
      request,
      new OAuthError(
        "account_session_unavailable",
        "temporarily_unavailable",
        503
      )
    );
  }
  if (result.status >= 300 && result.status < 400) {
    return await oauthRedirectPage(request, result);
  }
  if (!result.ok) {
    return await oauthErrorPage(result);
  }
  if (result.status !== 200) {
    return result;
  }
  const data = oauthConsent.parse(await result.json());
  return await privatePage({
    title: `Connect ${consentLabel(data.clientName)}`,
    content: <OAuthConsentPage data={data} />,
    headers: result.headers,
    turnstile: data.account === null && data.turnstileSiteKey !== null,
    script: consentArmScript,
  });
}
async function oauthRedirectPage(request: Request, result: Response) {
  if (request.method !== "POST" || result.status !== 303) {
    return result;
  }
  // Chromium checks the whole form redirect chain against form-action.
  // Finish the POST here before navigating to a callback that may itself
  // redirect to another origin (for example Gemini's Google callback).
  const callback = result.headers.get("Location")!;
  const headers = new Headers(result.headers);
  headers.delete("Location");
  return await privatePage({
    title: "Returning to your app",
    headers,
    content: (
      <SetupMessage
        title="Returning to your app"
        detail="Your answer was recorded. Continue below if you aren’t redirected automatically."
      >
        <a id="oauth-return" className={proseLink} href={callback}>
          Continue to your app
        </a>
      </SetupMessage>
    ),
    script:
      'window.location.replace(document.getElementById("oauth-return").href);',
  });
}
async function oauthAccount(request: Request, env: Env) {
  const session = authConfigured(env)
    ? await createAuth(env).api.getSession({ headers: request.headers })
    : null;
  return session ? { id: session.user.id, email: session.user.email } : null;
}

const browserError = z.object({
  title: z.string(),
  error_description: z.string(),
  reason: z.string(),
  stage: z.string(),
  reference: z.string(),
});
async function oauthErrorPage(response: Response): Promise<Response> {
  const error = browserError.parse(await response.json());
  return await privatePage({
    title: error.title,
    status: response.status,
    headers: response.headers,
    content: (
      <SetupMessage title={error.title} detail={error.error_description}>
        {error.reason === "sign_in_required" && (
          <a className={proseLink} href="/auth?connect=oauth">
            Sign in again
          </a>
        )}
        <details>
          <summary className="text-muted-foreground cursor-pointer text-[0.875rem]">
            Technical details
          </summary>
          <p className="text-muted-foreground text-[1.0625rem]">
            Stage: {error.stage}
            <br />
            Code: {error.reason}
            <br />
            Reference: {error.reference}
          </p>
        </details>
      </SetupMessage>
    ),
  });
}
