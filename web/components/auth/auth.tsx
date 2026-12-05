// Adapted from the Better Auth UI shadcn Auth view dispatcher.
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { EmailOtp, VerifyEmailOtp } from "./email-otp";
import { LastUsedBadge } from "./last-used-badge";
import { Password } from "./password";
import { ProviderButton } from "./provider-button";

export const signInTitle = "mb-1.5 font-serif text-[2rem] font-heading";
export const signInLede = "text-muted-foreground mb-[22px]";

type View =
  | { name: "signIn" | "signUp" | "emailOtp" }
  | { name: "verifyEmail" | "verifySignIn"; email: string };

const titles = {
  signIn: "Sign in",
  signUp: "Create an account",
  emailOtp: "Sign in with an email code",
  verifyEmail: "Verify your email",
  verifySignIn: "Check your inbox",
};

export function Auth({
  googleEnabled,
  otpEnabled,
  continueTo,
  lede,
}: {
  googleEnabled: boolean;
  otpEnabled: boolean;
  continueTo: string;
  lede: string;
}) {
  const [view, setView] = useState<View>({ name: "signIn" });
  const codeEntry = view.name === "verifyEmail" || view.name === "verifySignIn";
  const onSignedIn = () => {
    window.location.assign(continueTo);
  };

  return (
    <section className="signin" aria-labelledby="signin-title">
      <h2 id="signin-title" className={signInTitle}>
        {titles[view.name]}
      </h2>
      <p className={signInLede}>
        {codeEntry ? (
          <>
            Enter the six-digit code sent to{" "}
            <strong className="wrap-anywhere">{view.email}</strong>.
          </>
        ) : (
          lede
        )}
      </p>
      <div className="grid gap-4">
        {view.name === "signIn" && googleEnabled && (
          <>
            <ProviderButton continueTo={continueTo} />
            <div className="text-muted-foreground flex items-center gap-3 text-sm before:flex-1 before:border-t after:flex-1 after:border-t">
              or
            </div>
          </>
        )}
        <AuthView view={view} onChange={setView} onSignedIn={onSignedIn} />
      </div>
      <AuthLinks view={view.name} otpEnabled={otpEnabled} onChange={setView} />
    </section>
  );
}

function AuthView({
  view,
  onChange,
  onSignedIn,
}: {
  view: View;
  onChange: (view: View) => void;
  onSignedIn: () => void;
}) {
  if (view.name === "verifyEmail" || view.name === "verifySignIn") {
    return (
      <VerifyEmailOtp
        email={view.email}
        type={view.name === "verifyEmail" ? "email-verification" : "sign-in"}
        onSignedIn={onSignedIn}
      />
    );
  }
  if (view.name === "emailOtp") {
    return (
      <EmailOtp
        onCodeSent={(email) => onChange({ name: "verifySignIn", email })}
      />
    );
  }
  return (
    <Password
      key={view.name}
      signUp={view.name === "signUp"}
      onVerify={(email) => onChange({ name: "verifyEmail", email })}
      onSignedIn={onSignedIn}
    />
  );
}

function AuthLinks({
  view,
  otpEnabled,
  onChange,
}: {
  view: View["name"];
  otpEnabled: boolean;
  onChange: (view: View) => void;
}) {
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        className="min-w-36 flex-1"
        onClick={() =>
          onChange({ name: view === "signIn" ? "signUp" : "signIn" })
        }
      >
        {view === "signIn" ? "Create an account" : "Back to sign in"}
      </Button>
      {view === "signIn" && otpEnabled && (
        <Button
          type="button"
          variant="outline"
          className="min-w-36 flex-1"
          onClick={() => onChange({ name: "emailOtp" })}
        >
          Use an email code
          <LastUsedBadge method="email-otp" />
        </Button>
      )}
    </div>
  );
}
