import { KeyRound, Timer, TriangleAlert } from "lucide-react";

import type { OAuthConsent } from "../../src/server/oauth/consent";
import { RequesterName } from "./requester-name";
import { Button } from "./ui/button";

// Server-rendered without hydration: every action is a plain form submit or link.
const card =
  "bg-card mx-auto mt-6 mb-10 max-w-[540px] rounded-[16px] border p-7 max-sm:p-5";
const option = "rounded-[12px] border p-[18px]";
const optionTitle =
  "flex items-center gap-2 font-sans text-[0.9375rem] font-semibold";
const optionText = "text-muted-foreground mt-1 text-[0.875rem]";
const dangerNote =
  "mt-3.5 flex items-start gap-2.5 rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,var(--rule))] bg-[color-mix(in_srgb,var(--danger)_7%,var(--card))] px-3.5 py-2.5 text-[0.84375rem]";

/** Who is asking and where the access goes. Only the destination is verified. */
function ClientFacts({ data }: { data: OAuthConsent }) {
  const callback = new URL(data.redirectUri);
  const publisher = data.clientId.startsWith("https:")
    ? new URL(data.clientId).hostname
    : null;
  return (
    <div className="border-border my-5 border-y py-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2.5 text-[0.875rem]">
        <dt className="text-muted-foreground whitespace-nowrap">App</dt>
        <dd>
          <strong className="font-semibold">
            <RequesterName name={data.clientName} />
          </strong>
          <span className="text-muted-foreground">
            {publisher
              ? ` · published by ${publisher}`
              : " · name set by the app"}
          </span>
        </dd>
        <dt className="text-muted-foreground whitespace-nowrap">Returns to</dt>
        <dd className="break-all">
          <strong className="font-semibold">{callback.host}</strong>
          <span className="text-muted-foreground">
            {" "}
            · the sign-in finishes here
          </span>
        </dd>
      </dl>
      {callback.protocol === "http:" && (
        <p className={dangerNote}>
          <TriangleAlert
            size={16}
            className="text-destructive mt-0.5 flex-none"
            aria-hidden="true"
          />
          <span>
            This signs in a local app on your computer. Hither can’t tell which
            app is listening at this address, so only continue if you started it
            from an app you trust.
          </span>
        </p>
      )}
      <p className="text-muted-foreground mt-3.5 text-[0.84375rem]">
        Only approve a sign-in you just started.
      </p>
    </div>
  );
}

function SignedInChoice({
  data,
  email,
}: {
  data: OAuthConsent;
  email: string;
}) {
  return (
    <>
      <p className="mb-2 text-[0.875rem]">
        Signed in as <strong className="consent-account">{email}</strong>
      </p>
      <p className="text-muted-foreground mb-5 text-[0.875rem]">
        This links the app to your account. You can remove it from your
        dashboard at any time.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" name="decision" value="allow" data-arm>
          Connect <RequesterName name={data.clientName} />
        </Button>
        <CancelButton variant="outline" />
      </div>
    </>
  );
}

function AnonymousChoice({ data }: { data: OAuthConsent }) {
  return (
    <>
      <div className="grid gap-3.5">
        <div className={`${option} bg-paper/60`}>
          <h2 className={optionTitle}>
            <KeyRound size={16} className="text-primary" aria-hidden="true" />
            Sign in for lasting access
          </h2>
          <p className={`${optionText} mb-4`}>
            Keep computers connected until you remove them, and manage
            everything from your dashboard.
          </p>
          <Button asChild size="lg">
            <a href="/auth?connect=oauth">Sign in to connect</a>
          </Button>
        </div>
        <div className={`${option} bg-card`}>
          <h2 className={optionTitle}>
            <Timer
              size={16}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            Try for 24 hours without an account
          </h2>
          <p className={`${optionText} mb-3.5`}>
            Each computer disconnects after 24 hours, up to 5 at a time. You can
            save it to an account later.
          </p>
          {data.turnstileSiteKey ? (
            <>
              <div
                className="cf-turnstile mb-3.5 min-h-[65px]"
                data-sitekey={data.turnstileSiteKey}
                data-action="oauth_anonymous"
                data-cdata={data.requestBinding}
              />
              <Button
                type="submit"
                variant="outline"
                size="lg"
                name="decision"
                value="anonymous"
                data-arm
              >
                Continue without an account
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground text-[0.84375rem]">
              Temporary access without an account isn’t available right now.
              Sign in above to connect.
            </p>
          )}
        </div>
      </div>
      <div className="mt-4">
        <CancelButton variant="ghost" />
      </div>
    </>
  );
}

function CancelButton({ variant }: { variant: "outline" | "ghost" }) {
  return (
    <Button
      type="submit"
      size="lg"
      variant={variant}
      name="decision"
      value="deny"
      formNoValidate
    >
      Cancel
    </Button>
  );
}

export function OAuthConsentPage({ data }: { data: OAuthConsent }) {
  return (
    <section className={card}>
      <p className="text-muted-foreground text-[0.8125rem]">Agent sign-in</p>
      <h1 className="font-heading mt-1 font-serif text-[1.875rem] leading-[1.2]">
        Connect <RequesterName name={data.clientName} />
      </h1>
      <p className="text-muted-foreground mt-2 text-[0.9375rem]">
        Sign this app into Hither. Signing in gives it no new computer access.
        Any computer you already approved for this app stays approved.
      </p>
      <ClientFacts data={data} />
      <form method="post" action="/oauth/authorize">
        <input type="hidden" name="request_id" value={data.requestId} />
        {data.account ? (
          <SignedInChoice data={data} email={data.account.email} />
        ) : (
          <AnonymousChoice data={data} />
        )}
      </form>
    </section>
  );
}
