// Adapted from the Better Auth UI shadcn registry (radix-nova/auth).
import { renderProviderIcon, useSignInSocial } from "@better-auth-ui/react";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { authClient } from "@/lib/auth-client";

import { LastUsedBadge } from "./last-used-badge";

export function ProviderButton({ continueTo }: { continueTo: string }) {
  const [error, setError] = useState("");
  const { mutate: signInSocial, isPending } = useSignInSocial(authClient, {
    meta: { errorPresentation: "inline" },
    onError: (failure) => {
      setError(failure.message || "Google sign-in failed. Try again.");
    },
  });

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={isPending}
        onClick={() => {
          setError("");
          signInSocial({
            provider: "google",
            callbackURL: new URL(continueTo, window.location.href).href,
          });
        }}
      >
        {isPending ? (
          <LoaderCircle aria-hidden="true" className="animate-spin" />
        ) : (
          renderProviderIcon("google")
        )}
        Continue with Google
        <LastUsedBadge method="google" />
      </Button>
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
