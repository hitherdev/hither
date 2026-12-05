import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { AccountSignIn } from "../components/account-signin";
import { ConnectionShell, SetupMessage } from "../components/connection-setup";
import { loadConsoleAccount } from "../lib/console.functions";

export const Route = createFileRoute("/auth")({
  validateSearch: ({ connect }: Record<string, unknown>) => {
    if (connect === "claude" || connect === "oauth" || connect === "claim") {
      return { connect };
    }
    if (connect !== undefined) {
      throw new Error("Invalid connect search parameter");
    }
    return {};
  },
  loader: async () => await loadConsoleAccount(),
  component: AuthPage,
});
function AuthPage() {
  const account = Route.useLoaderData();
  const { connect } = Route.useSearch();
  const destination =
    connect === "claim"
      ? "/claim"
      : connect
        ? "/oauth/authorize/resume"
        : "/dashboard";
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Performs an imperative browser redirect once signed in.
  useEffect(() => {
    if (account.user) {
      window.location.replace(destination);
    }
  }, [account.user, destination]);
  if (account.user) {
    return (
      <ConnectionShell>
        <SetupMessage
          title="You’re signed in."
          detail={`Taking you back to ${connect ? "your agent" : "your dashboard"}…`}
        />
      </ConnectionShell>
    );
  }
  return (
    <AccountSignIn
      {...account}
      continueTo={destination}
      lede={
        connect
          ? "Sign in to connect your agent. You’ll choose computers and what it can use after this."
          : "Your account keeps your computers and agents in one place."
      }
    />
  );
}
