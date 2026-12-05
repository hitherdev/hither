import { lastLoginMethodPlugin } from "@better-auth-ui/core/plugins/last-login-method";
import { AuthProvider } from "@better-auth-ui/react";

import { authClient } from "../lib/auth-client";
import { Auth, signInLede, signInTitle } from "./auth/auth";

const authPlugins = [lastLoginMethodPlugin()];

export function SignIn({
  googleEnabled,
  configured,
  otpEnabled = false,
  continueTo = "/dashboard",
  lede = "Your account keeps your computers and agents in one place.",
}: {
  googleEnabled: boolean;
  configured: boolean;
  otpEnabled?: boolean;
  continueTo?: string;
  lede?: string;
}) {
  if (!configured) {
    return (
      <section className="signin" aria-labelledby="signin-title">
        <h2 id="signin-title" className={signInTitle}>
          Sign in
        </h2>
        <p role="status" className={signInLede}>
          Sign-in is unavailable. Try again shortly.
        </p>
      </section>
    );
  }

  return (
    <AuthProvider
      authClient={authClient}
      plugins={authPlugins}
      navigate={({ to }) => {
        window.location.assign(to);
      }}
    >
      <Auth
        googleEnabled={googleEnabled}
        otpEnabled={otpEnabled}
        continueTo={continueTo}
        lede={lede}
      />
    </AuthProvider>
  );
}
