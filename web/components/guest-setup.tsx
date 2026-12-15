import { useMutation, useQuery } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import {
  readConnection,
  saveConnectionPermissions,
  stopConnection,
  ConnectionRequestError,
  connectionEnded,
} from "../lib/connection-client";
import type { ConnectionView } from "../lib/connection-client";
import { readGuestSetupKey } from "../lib/guest-setup-session";
import { reportSetupOpened } from "../lib/product-events";
import {
  ConnectionShell,
  ConnectionPanel,
  SetupMessage,
} from "./connection-setup";
import { NoLink } from "./no-link";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";

export function GuestSetup() {
  const [session, setSession] = useState<{
    key: string;
    instance: string;
  } | null>(null);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Subscribes to hashchange/popstate to read the setup key from the URL fragment.
  useEffect(() => {
    function syncKey() {
      const key = readGuestSetupKey();
      setSession((previous) =>
        previous?.key === key
          ? previous
          : {
              key,
              instance: (
                crypto.getRandomValues(new Uint32Array(1))[0] ?? 0
              ).toString(16),
            }
      );
    }
    syncKey();
    window.addEventListener("hashchange", syncKey);
    window.addEventListener("popstate", syncKey);
    return () => {
      window.removeEventListener("hashchange", syncKey);
      window.removeEventListener("popstate", syncKey);
    };
  }, []);
  const view = useQuery({
    queryKey: ["guest-setup", session?.instance],
    queryFn: async () => await readConnection(session!.key),
    enabled: Boolean(session?.key),
    retry: false,
    refetchInterval: (query) =>
      pollingInterval(query.state.data?.state, query.state.error),
  });
  const stop = useMutation({
    mutationFn: async () => await stopConnection(session!.key),
    retry: false,
    onSuccess: async () => await view.refetch(),
    onError: async () => await view.refetch(),
  });
  const analyticsId = view.data?.analyticsId;
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Sends setup_opened to the product-events endpoint once the link loads.
  useEffect(() => {
    if (analyticsId) {
      reportSetupOpened(analyticsId);
    }
  }, [analyticsId]);
  return (
    <ConnectionShell>
      {session && !session.key ? (
        <NoLink />
      ) : view.isError ? (
        <SetupMessage
          title="We couldn’t open this link."
          detail={view.error.message}
        >
          <Button
            type="button"
            size="lg"
            variant="outline"
            onClick={async () => await view.refetch()}
          >
            Try again
          </Button>
        </SetupMessage>
      ) : view.data ? (
        <ConnectionPanel
          key={session?.instance}
          data={view.data}
          savePermissions={async (value) => {
            const saved = await saveConnectionPermissions(session!.key, value);
            // Refresh before the page moves on, so Change and Custom start
            // from what was just saved rather than the last poll.
            await view.refetch();
            return saved;
          }}
          stop={() => {
            stop.mutate();
          }}
          stopping={stop.isPending}
          error={stop.error?.message}
        />
      ) : (
        <Alert className="mt-1 mb-7" role="status">
          <LoaderCircle className="animate-spin" aria-hidden="true" />
          <AlertDescription>Opening your link…</AlertDescription>
        </Alert>
      )}
    </ConnectionShell>
  );
}

function pollingInterval(
  state: ConnectionView["state"] | undefined,
  error: unknown
) {
  if (error instanceof ConnectionRequestError && error.status < 500) {
    return false;
  }
  if (connectionEnded(state)) {
    return false;
  }
  // Approval needs a quick response. Once paired, refresh presence less
  // often. Focus, reconnect and local changes still refresh immediately.
  return state === "connected" || state === "offline" ? 30_000 : 3000;
}
