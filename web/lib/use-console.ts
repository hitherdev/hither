import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { authClient } from "./auth-client";
import { activityRequest, consoleRequest } from "./console-client";
import type {
  ActivityPage,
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
    // Setup and presence refresh on entry, focus, reconnect and after each
    // change. Only a request waiting for approval on a computer is polled
    // quickly; otherwise a visible tab refreshes presence once a minute.
    refetchInterval: (query) =>
      query.state.data?.grants.some((g) => g.status === "pending")
        ? 5000
        : 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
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

/**
 * History for Home and Activity, newest first, one page at a time. Other
 * panes leave it disabled, so they ask no computer for history. A visible
 * first page refreshes every 30 seconds; once older pages are loaded, only
 * focus or reconnect refreshes them.
 */
export function useConsoleActivity(
  accountId: string,
  initialPage: ActivityPage | undefined,
  enabled: boolean
) {
  return useInfiniteQuery({
    queryKey: ["console-activity", accountId],
    initialPageParam: null as ActivityPage["next"],
    queryFn: async ({ pageParam }) => await activityRequest(pageParam),
    getNextPageParam: (page) => page.next,
    initialData: initialPage
      ? { pages: [initialPage], pageParams: [null] }
      : undefined,
    enabled,
    staleTime: 15_000,
    refetchInterval: (query) =>
      (query.state.data?.pages.length ?? 1) > 1 ? false : 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: 1,
  });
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
