import { z } from "zod";

import { extensionList } from "../shared/extensions";
import { callHandle } from "../shared/handle";
import { folderRulesSchema, permissionsSchema } from "../shared/permissions";
import { sharingSchema } from "../shared/sharing";

/** A setup link. Windows adds a slash after the host when one is clicked. */
export const setupLink =
  /^hither:\/\/connect\/?\?code=(?<code>[CE]-[A-F0-9]{12})$/;

export interface LocalMenuItem {
  icon?: string;
  id?: string;
  title?: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  items?: LocalMenuItem[];
}
const menuItem: z.ZodType<LocalMenuItem> = z.lazy(() =>
  z.object({
    icon: z.string().optional(),
    id: z.string().optional(),
    title: z.string().optional(),
    enabled: z.boolean().optional(),
    checked: z.boolean().optional(),
    separator: z.boolean().optional(),
    items: z.array(menuItem).optional(),
  })
);
export const permissionRow = z.enum([
  "files",
  "terminal",
  "browser",
  "mcp",
  "desktop",
]);
export const privacyPermissionSchema = z.enum([
  "accessibility",
  "screen_recording",
  "full_disk_access",
]);
export const privacyStateSchema = z.enum([
  "granted",
  "denied",
  "not_required",
  "unknown",
]);
const empty = z.strictObject({});
const accepted = z.object({ accepted: z.boolean() });
export const localOperations = {
  "privacy.status": {
    input: empty,
    output: z.array(
      z.object({
        permission: privacyPermissionSchema,
        title: z.string(),
        state: privacyStateSchema,
        settingsUrl: z.string().optional(),
      })
    ),
  },
  "helper.quit": { input: empty, output: accepted },
  "sessions.list": {
    input: empty,
    output: z.object({
      pid: z.int(),
      sessions: z.array(
        z.object({
          id: callHandle,
          authority: z.string(),
          command: z.string(),
          running: z.boolean(),
          waitingForInput: z.boolean(),
          code: z.number().nullable(),
        })
      ),
    }),
  },
  "sessions.kill": {
    input: z.strictObject({ sessionId: callHandle }),
    output: accepted,
  },
  "connections.list": {
    input: empty,
    output: z.object({
      connections: z.array(
        z.object({
          grantId: z.uuid(),
          agentName: z.string(),
          permissions: permissionsSchema,
          expiresAt: z.number().nullable(),
          mcpServers: z.array(z.string()).nullable(),
          /** Its folder rules as paths; approving here keeps exactly these. */
          folders: folderRulesSchema,
          /** The account that connected it from its Connect screen, or null when approved here. */
          grantedBy: z.string().nullable(),
        })
      ),
      notifyAgents: z.boolean(),
      /** The account that manages this machine, as the Worker knows it. */
      account: z
        .object({
          id: z.string(),
          email: z.string(),
          revision: z.number(),
          sharing: z.boolean(),
        })
        .nullable(),
    }),
  },
  "sharing.status": {
    input: empty,
    output: z.object({
      /** This helper's own record, which every remote grant is checked against. */
      sharing: sharingSchema.nullable(),
      /** Shared MCP servers changed since sharing, paused until shared again. */
      changed: z.array(z.string()),
      /** The account the Worker mirrors, or null when it cannot be reached. */
      account: z
        .object({ id: z.string(), email: z.string(), revision: z.number() })
        .nullable(),
      /** Whether the Worker's copy matches this helper's revision. */
      synced: z.boolean(),
    }),
  },
  /** Asks at the machine, item by item; only that answer can raise the limit. */
  "sharing.change": { input: empty, output: accepted },
  "sharing.stop": { input: empty, output: accepted },
  "connections.permissions": {
    input: z.union([
      z.strictObject({ grantId: z.uuid(), permissions: permissionsSchema }),
      // One row, applied to the permissions read in the same request.
      z.strictObject({
        grantId: z.uuid(),
        row: permissionRow,
        enabled: z.boolean(),
      }),
    ]),
    output: z.object({ permissions: permissionsSchema }),
  },
  "connections.revoke": {
    // The window asks its own question before it sends `confirmed`.
    input: z.strictObject({
      grantId: z.uuid(),
      confirmed: z.boolean().optional(),
    }),
    output: accepted,
  },
  "device.revoke": { input: empty, output: accepted },
  "device.settings": {
    input: z.strictObject({ notifyAgents: z.boolean().optional() }),
    output: z.object({ notifyAgents: z.boolean() }),
  },
  status: {
    input: empty,
    output: z.object({
      pid: z.int().nullable(),
      state: z.enum([
        "connecting",
        "connected",
        "offline",
        "update_required",
        "stopped",
        "unpaired",
      ]),
      url: z.string(),
      deviceId: z.string().nullable(),
      name: z.string(),
      protocolVersion: z.int(),
      lastUpdateCheck: z.unknown(),
      updateStaged: z.boolean(),
      appVersion: z.string().nullable(),
      desktop: z.object({
        controller: z.string().nullable(),
        paused: z.boolean(),
      }),
    }),
  },
  "setup.connect": {
    input: z.strictObject({
      link: z.string().regex(setupLink).optional(),
    }),
    output: accepted,
  },
  "extensions.list": { input: empty, output: extensionList },
  "extensions.decide": {
    input: z.strictObject({
      connectionId: z.uuid(),
      decision: z.enum(["allow", "deny"]).optional(),
    }),
    output: accepted,
  },
  "browser.menu": { input: empty, output: menuItem },
  "browser.click": {
    input: z.strictObject({ id: z.string().startsWith("browser:").max(8192) }),
    output: accepted,
  },
  /** The person's controls: open it, take it over from agents, or hand it back. */
  "browser.control": {
    input: z.strictObject({ action: z.enum(["open", "takeover", "return"]) }),
    output: accepted,
  },
  /** Which profile agents use when a call names none. */
  "browser.use": {
    input: z.strictObject({ profile: z.union([z.literal("blank"), z.uuid()]) }),
    output: accepted,
  },
  "browser.status": {
    input: empty,
    output: z.object({
      selected: z.object({ id: z.uuid(), name: z.string() }).nullable(),
      missing: z.boolean(),
      controller: z.string().nullable(),
      heldByPerson: z.boolean(),
      otherProfileHeld: z.boolean(),
      running: z.boolean(),
      visible: z.boolean(),
    }),
  },
  "browser.list": {
    input: empty,
    output: z.array(
      z.object({
        browser: z.string(),
        name: z.string(),
        profiles: z.array(z.object({ id: z.string(), name: z.string() })),
        note: z.string().optional(),
      })
    ),
  },
  "browser.profiles": {
    input: empty,
    output: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        source: z.string(),
        importedAt: z.string(),
      })
    ),
  },
  "browser.import": {
    input: z.strictObject({
      source: z.string().min(1).max(100),
      profile: z.string().max(4096).optional(),
      confirmed: z.literal(true).optional(),
    }),
    output: z.record(z.string(), z.unknown()),
  },
  "browser.remove": {
    input: z.strictObject({
      profile: z.uuid(),
      confirmed: z.literal(true).optional(),
    }),
    output: accepted,
  },
  "mcp.list": {
    input: empty,
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        sources: z.array(z.string()),
        disabledIn: z.array(z.string()),
        transport: z.enum(["stdio", "http"]).nullable(),
        scope: z.enum(["user", "project"]),
        state: z.enum([
          "ready",
          "off",
          "disabled_in_source",
          "needs_selection",
          "reconfirm",
          "missing_command",
          "unsupported",
          "malformed",
          "project_scoped",
        ]),
        endpoint: z.string().optional(),
      })
    ),
  },
  "mcp.set": {
    input: z.strictObject({
      server: z.string().min(1).max(200),
      enabled: z.boolean(),
      // The CLI confirms in its own terminal before sending this.
      confirmed: z.literal(true).optional(),
    }),
    output: accepted,
  },
  "mcp.forget": {
    input: z.strictObject({ server: z.string().min(1).max(200) }),
    output: accepted,
  },
  "update.check": {
    input: empty,
    output: z.enum(["current", "ready", "busy", "scheduled"]),
  },
  "update.restart": { input: empty, output: accepted },
  "connection.reconnect": { input: empty, output: accepted },
  "ui.open": { input: empty, output: accepted },
  "desktop.stop": { input: empty, output: accepted },
  "desktop.resume": { input: empty, output: accepted },
} as const;
export type LocalOperation = keyof typeof localOperations;
export type LocalInput<K extends LocalOperation> = z.infer<
  (typeof localOperations)[K]["input"]
>;
export type LocalOutput<K extends LocalOperation> = z.infer<
  (typeof localOperations)[K]["output"]
>;
export type LocalDispatch = <K extends LocalOperation>(
  operation: K,
  input: LocalInput<K>
) => Promise<LocalOutput<K>>;
