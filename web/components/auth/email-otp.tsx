// Adapted from the Better Auth UI shadcn email-otp and verify-email-otp views.
import {
  useSendVerificationOtp,
  useSignInEmailOtp,
  useVerifyEmailOtp,
} from "@better-auth-ui/react/plugins/email-otp";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

import { runAuthFormAction, useAuthForm } from "./auth-form";
import { CodeInput } from "./code-input";

export function EmailOtp({
  onCodeSent,
}: {
  onCodeSent: (email: string) => void;
}) {
  const { mutateAsync: sendVerificationOtp } = useSendVerificationOtp(
    authClient,
    {
      meta: { errorPresentation: "inline" },
      onSuccess: (_data, { email }) => onCodeSent(email),
    }
  );
  const form = useAuthForm({
    defaultValues: { email: "" },
    onSubmit: async ({ value }) => {
      await sendVerificationOtp({ email: value.email.trim(), type: "sign-in" });
    },
  });

  return (
    <form.AppForm>
      <form.AuthFormRoot className="grid gap-4">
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
        <form.AuthFormServerError />
        <form.AuthFormSubmitButton size="lg">
          Send code
        </form.AuthFormSubmitButton>
      </form.AuthFormRoot>
    </form.AppForm>
  );
}

export function VerifyEmailOtp({
  email,
  type,
  onSignedIn,
}: {
  email: string;
  type: "sign-in" | "email-verification";
  onSignedIn: () => void;
}) {
  const options = {
    meta: { errorPresentation: "inline" },
    onSuccess: onSignedIn,
  };
  const { mutateAsync: verifyEmailOtp } = useVerifyEmailOtp(
    authClient,
    options
  );
  const { mutateAsync: signInEmailOtp } = useSignInEmailOtp(
    authClient,
    options
  );
  const { mutateAsync: sendVerificationOtp, isPending: isSending } =
    useSendVerificationOtp(authClient, {
      meta: { errorPresentation: "inline" },
    });
  const verify =
    type === "email-verification" ? verifyEmailOtp : signInEmailOtp;
  const form = useAuthForm({
    defaultValues: { otp: "" },
    onSubmit: async ({ value }) => {
      await verify({ email, otp: value.otp });
    },
  });

  return (
    <form.AppForm>
      <form.AuthFormRoot className="grid gap-4">
        <form.AppField name="otp">
          {(field) => (
            <CodeInput
              label={
                type === "email-verification"
                  ? "Verification code"
                  : "Sign-in code"
              }
              name={field.name}
              value={field.state.value}
              onChange={field.handleChange}
              onBlur={field.handleBlur}
              disabled={isSending}
            />
          )}
        </form.AppField>
        <form.AuthFormServerError />
        <form.AuthFormSubmitButton size="lg" disabled={isSending}>
          {type === "email-verification" ? "Verify email" : "Sign in"}
        </form.AuthFormSubmitButton>
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(isSubmitting) => (
            <Button
              type="button"
              variant="link"
              className="justify-self-start px-0"
              disabled={isSending || isSubmitting}
              onClick={async () => {
                await runAuthFormAction(form, async () => {
                  await sendVerificationOtp({ email, type });
                  form.resetField("otp");
                });
              }}
            >
              {isSending ? "Sending code…" : "Resend code"}
            </Button>
          )}
        </form.Subscribe>
      </form.AuthFormRoot>
    </form.AppForm>
  );
}
