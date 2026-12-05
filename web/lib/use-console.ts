import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { authClient } from "./auth-client";
import { consoleRequest } from "./console-client";
import type {
  ConsoleAction,
  ConsoleData,
  ConsoleInput,
  ConsoleResult,
} from "./console-client";

export function useConsole(accountId: string, initialSnapshot?: ConsoleData) {
  const router = useRouter();
  const cache = useQueryClient();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const key = ["console", accountId];
  const snapshot = useQuery({
    queryKey: key,
    initialData: initialSnapshot,
    refetchOnMount: !initialSnapshot,
    queryFn: async () => await consoleRequest(),
    refetchInterval: 5000,
    retry: 1,
  });
  const mutation = useMutation({
    mutationFn: async ({
      action,
      input,
    }: {
      action: ConsoleAction;
      input: ConsoleInput<ConsoleAction>;
    }) => await consoleRequest(action, input),
    retry: false,
    onSuccess: async () => await cache.invalidateQueries({ queryKey: key }),
  });
  async function act<A extends ConsoleAction>(
    action: A,
    input: ConsoleInput<A>
  ): Promise<ConsoleResult<A> | undefined> {
    setError("");
    setMessage("");
    try {
      // React Query stores a union of actions; this request retains its action's result.
      const result = (await mutation.mutateAsync({
        action,
        input,
      })) as ConsoleResult<A>;
      setMessage(actionMessage(action));
      return result;
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : "Could not save changes."
      );
    }
  }
  async function logout() {
    await authClient.signOut();
    cache.clear();
    await router.invalidate();
  }
  return {
    snapshot,
    act,
    busy: mutation.isPending,
    message,
    error,
    dismissMessage: () => {
      setMessage("");
    },
    logout,
  };
}

function actionMessage(action: ConsoleAction): string {
  const messages: Partial<Record<ConsoleAction, string>> = {
    device: "Device settings saved.",
    permissions: "Connection permissions saved.",
    disconnect: "Agent disconnected.",
    "disconnect-device": "All access to this computer ended.",
    folder: "Folder saved.",
    "revoke-agent": "Agent disconnected.",
  };
  return messages[action] ?? "";
}
