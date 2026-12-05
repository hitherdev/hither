import { SetupMessage } from "../components/connection-setup";
import { setupCard, stepText, stepTitle } from "../components/site-chrome";
import { Button } from "../components/ui/button";
import { authConfigured, createAuth } from "./auth.server";
import { claimScript } from "./claim-script";
import { privatePage } from "./private-page";

const claimText = `${stepText} text-[1.0625rem]`;

export async function claimPage(request: Request, env: Env): Promise<Response> {
  const session = authConfigured(env)
    ? await createAuth(env).api.getSession({ headers: request.headers })
    : null;
  return await privatePage({
    title: "Claim your agent",
    script: claimScript,
    content: (
      <SetupMessage
        title="Link this agent to your account"
        detail="Confirm only if you asked your agent for this link."
      >
        <section className={`${setupCard} mt-7`}>
          <h2 className={stepTitle}>
            <bdi id="claim-agent-name">Your agent</bdi>
          </h2>
          <p className={claimText}>Agent names are unverified.</p>
          <p id="claim-message" role="status" className={claimText}>
            Opening the claim link…
          </p>
          {session ? (
            <>
              <p className={claimText}>{session.user.email}</p>
              <Button
                id="claim-confirm"
                type="button"
                disabled
                size="site"
                className="mt-1"
              >
                Confirm agent claim
              </Button>
            </>
          ) : (
            <Button asChild className="mt-1">
              <a id="claim-signin" href="/auth?connect=claim">
                Sign in
              </a>
            </Button>
          )}
          <p className={`${claimText} my-4`}>
            Linking moves the agent into your account. Its computers,
            permissions and expiry stay the same. To keep access to a computer
            longer, allow it on that computer when the agent asks.
          </p>
          <noscript>
            Enable JavaScript to open this private claim link.
          </noscript>
        </section>
      </SetupMessage>
    ),
  });
}
