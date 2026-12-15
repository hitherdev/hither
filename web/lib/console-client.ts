import type { ConsoleResult } from "../../src/server/console/console";
import { encodeActivityCursor } from "../../src/server/console/contracts";
import type {
  ActivityPage,
  ConsoleAction,
  ConsoleInput,
  ConsoleData,
} from "../../src/server/console/contracts";

export type {
  ActivityEntry,
  ActivityPage,
  ConsoleAction,
  ConsoleInput,
  ConsoleData,
  Device,
  Agent,
  AgentWebhookHost,
  Folder,
  Grant,
  Rule,
  Enrollment,
} from "../../src/server/console/contracts";
export type { ConsoleResult } from "../../src/server/console/console";
const errors: Record<string, string> = {
  connection_not_claimable:
    "This connection cannot be saved. It must be locally approved, not stopped, and within 24 hours after access expires.",
  device_belongs_to_another_account:
    "This computer belongs to another account.",
  sign_in_required: "Sign in again to continue.",
  folder_not_on_device: "Choose folders from this computer.",
  too_many_pending_devices: "Finish one of your pending device setups first.",
  device_not_found: "This computer is not in your account.",
  agent_not_found: "This agent is not in your account.",
};
export type ConsoleAct = <A extends ConsoleAction>(
  action: A,
  input: ConsoleInput<A>
) => Promise<ConsoleResult<A> | undefined>;

export function consoleRequest(): Promise<ConsoleData>;
export function consoleRequest<A extends ConsoleAction>(
  action: A,
  data: ConsoleInput<A>
): Promise<ConsoleResult<A>>;
export async function consoleRequest(
  action?: ConsoleAction,
  data?: unknown
): Promise<unknown> {
  const response = await fetch(
    action ? `/api/console/${action}` : "/api/console",
    {
      method: action ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: action ? JSON.stringify(data ?? {}) : undefined,
      cache: "no-store",
    }
  );
  const result: unknown = await response.json();
  if (!response.ok) {
    throw new Error(consoleError(result));
  }
  return result;
}

/** One page of history, newest first; `before` continues an earlier page. */
export async function activityRequest(
  before: ActivityPage["next"]
): Promise<ActivityPage> {
  const query = before
    ? `?before=${encodeURIComponent(encodeActivityCursor(before))}`
    : "";
  const response = await fetch(`/api/console/activity${query}`, {
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    throw new Error(
      consoleError(
        result,
        "Could not load activity. Check your connection and try again."
      )
    );
  }
  return result as ActivityPage;
}

function consoleError(
  result: unknown,
  fallback = "Could not save changes. Check your connection and try again."
): string {
  const code =
    typeof result === "object" &&
    result !== null &&
    "error" in result &&
    typeof result.error === "string"
      ? result.error
      : "";
  return errors[code] ?? fallback;
}
