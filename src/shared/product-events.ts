import { z } from "zod";

import { clientLabels } from "./client-label";
import type { Client } from "./client-label";

export { clientLabel } from "./client-label";
export type { Client } from "./client-label";

/**
 * Product analytics contract. Events carry only bounded labels: never names,
 * prompts, commands, paths, arguments, emails, URLs, or raw error text.
 */

export type Platform = "darwin" | "linux" | "win32" | "other";
export function platformLabel(platform: string | undefined): Platform {
  return platform === "darwin" || platform === "linux" || platform === "win32"
    ? platform
    : "other";
}

export type AgentKind = "account" | "anonymous";
export function agentKindLabel(kind: string | null | undefined): AgentKind {
  return kind === "account" ? "account" : "anonymous";
}

export type ExecutionMode = "direct" | "queued";
export type Capability =
  | "files_read"
  | "files_write"
  | "terminal"
  | "browser"
  | "desktop"
  | "local_mcp"
  | "transfer"
  | "other";

const appSelection = z.strictObject({
  app: z.enum(clientLabels),
  surface: z.enum(["landing", "connect_ai"]),
  action: z.enum(["open_link", "copy_setup", "copy_mcp_url"]),
});
export type AppSelection = z.infer<typeof appSelection>;

/** What a browser may send to `/api/product-events`. */
export const browserEvent = z.discriminatedUnion("event", [
  appSelection.extend({
    event: z.literal("ai_app_selected"),
    visitor: z.string().regex(/^visitor:[\da-f-]{36}$/),
  }),
  z.strictObject({
    event: z.literal("setup_opened"),
    connection: z.string().regex(/^connection:[\da-f]{64}$/),
    form_factor: z.enum(["mobile", "desktop"]),
  }),
]);
export type BrowserEvent = z.infer<typeof browserEvent>;

type EndedReason =
  | "cancelled"
  | "denied"
  | "revoked"
  | "computer_removed"
  | "expired";
export type EndedSource =
  | "setup_page"
  | "helper_prompt"
  | "tray"
  | "dashboard"
  | "agent_revoked"
  | "device_removed"
  | "replaced"
  | "expiry_sweep";

/** Events the Worker and broker send, each with the identity it is keyed by. */
export type ServerEvent =
  | { event: "oauth_consent_viewed"; client: Client; has_account: boolean }
  | {
      event: "oauth_consent_decided";
      decision: "allow" | "anonymous" | "deny";
      client: Client;
    }
  | {
      event: "connection_requested";
      agent_kind: AgentKind;
      client: Client;
      temporary: boolean;
      req_read: boolean;
      req_write: boolean;
      req_terminal: boolean;
      req_browser: boolean;
      req_desktop: boolean;
      req_mcp: boolean;
    }
  | { event: "setup_link_emailed"; recipient: "account" | "custom" }
  | { event: "setup_opened"; form_factor: "mobile" | "desktop" }
  | {
      event: "pairing_inspected";
      platform: Platform;
      agent_kind: AgentKind;
      temporary: boolean;
    }
  | {
      event: "connection_activated";
      is_new_device: boolean;
      platform: Platform;
      agent_kind: AgentKind;
      client: Client;
      temporary: boolean;
      terminal_mode: "off" | "sandboxed" | "full";
      read_scope: "off" | "selected" | "all";
      write_scope: "off" | "selected" | "all";
      browser: boolean;
      desktop: boolean;
      mcp: boolean;
      narrowed: boolean;
      time_to_approve_sec: number;
    }
  | {
      event: "connection_ended";
      reason: EndedReason;
      was_active: boolean;
      source: EndedSource;
    }
  | {
      event: "first_work_completed";
      capability: Capability;
      execution_mode: ExecutionMode;
      time_since_approval_sec: number | null;
    }
  | {
      event: "agent_active_day";
      capability: Capability;
      agent_kind: AgentKind;
      client: Client;
    }
  | { event: "agent_claimed"; client: Client }
  | {
      event: "connection_extension_decided";
      decision: "allow" | "deny";
      was_expired: boolean;
    }
  | Omit<Extract<BrowserEvent, { event: "ai_app_selected" }>, "visitor">;
