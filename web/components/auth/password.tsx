// Adapted from the Better Auth UI shadcn sign-in and sign-up registry views.
import { getAuthErrorCode } from "@better-auth-ui/core";
import { useSignInEmail, useSignUpEmail } from "@better-auth-ui/react";

import { authClient } from "@/lib/auth-client";
import { accountPasswordMinLength } from "@/lib/auth-schema";

import { useAuthForm } from "./auth-form";
import { LastUsedBadge } from "./last-used-badge";
import { PasswordStrength } from "./password-strength";

export function Password({
  signUp,
  onVerify,
  onSignedIn,
}: {
  signUp: boolean;
  onVerify: (email: string) => void;
  onSignedIn: () => void;
}) {
  const { mutateAsync: signInEmail } = useSignInEmail(authClient, {
    meta: { errorPresentation: "inline" },
    onSuccess: onSignedIn,
  });
  const { mutateAsync: signUpEmail } = useSignUpEmail(authClient, {
    onSuccess: (_data, { email }) => onVerify(email),
  });

  const form = useAuthForm({
    defaultValues: { email: "", password: "", name: "" },
    onSubmit: async ({ value }) => {
      const email = value.email.trim();
      const { name, password } = value;
      if (signUp) {
        await signUpEmail({ email, name, password });
        return;
      }
      try {
        await signInEmail({ email, password });
      } catch (error) {
        if (getAuthErrorCode(error) !== "EMAIL_NOT_VERIFIED") {
          throw error;
        }
        onVerify(email);
      }
    },
  });
  const passwordAutocomplete = signUp ? "new-password" : "current-password";

  return (
    <form.AppForm>
      <form.AuthFormRoot className="grid gap-4">
        {signUp && (
          <form.AppField name="name">
            {(field) => (
              <field.AuthFormTextField
                label="Your name"
                autoComplete="name"
                maxLength={80}
                required
              />
            )}
          </form.AppField>
        )}
        <form.AppField name="email">
          {(field) => (
            <field.AuthFormTextField
              label="Email address"
              type="email"
              autoComplete="email"
              required
            />
          )}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <div className="grid gap-2">
              <field.AuthFormTextField
                label="Password"
                type="password"
                autoComplete={passwordAutocomplete}
                minLength={accountPasswordMinLength}
                maxLength={128}
                description={
                  signUp
                    ? `Use ${accountPasswordMinLength} or more characters.`
                    : undefined
                }
                required
              />
              {signUp && <PasswordStrength password={field.state.value} />}
            </div>
          )}
        </form.AppField>
        <form.AuthFormServerError />
        <form.AuthFormSubmitButton size="lg">
          {signUp ? "Create account" : "Sign in"}
          {!signUp && <LastUsedBadge method="email" />}
        </form.AuthFormSubmitButton>
      </form.AuthFormRoot>
    </form.AppForm>
  );
}
