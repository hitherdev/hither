import { z } from "zod";

import { extensionList } from "../shared/extensions";
import { callHandle } from "../shared/handle";
import { permissionsSchema } from "../shared/permissions";

export interface LocalMenuItem {
  id?: string;
  title?: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  items?: LocalMenuItem[];
}
const menuItem: z.ZodType<LocalMenuItem> = z.lazy(() =>
  z.object({
    id: z.string().optional(),
    title: z.string().optional(),
    enabled: z.boolean().optional(),
    checked: z.boolean().optional(),
    separator: z.boolean().optional(),
    items: z.array(menuItem).optional(),
  })
);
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
        })
      ),
      notifyAgents: z.boolean(),
    }),
  },
  "connections.permissions": {
    input: z.strictObject({
      grantId: z.uuid(),
      permissions: permissionsSchema,
    }),
    output: z.object({ permissions: permissionsSchema }),
  },
  "connections.revoke": {
    input: z.strictObject({ grantId: z.uuid() }),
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
      daemonSha256: z.string().nullable(),
      lastUpdateCheck: z.unknown(),
      updateStaged: z.boolean(),
      appVersion: z.string().nullable(),
    }),
  },
  "setup.connect": {
    input: z.strictObject({
      link: z
        .string()
        .regex(/^hither:\/\/connect\?code=[CE]-[A-F0-9]{12}$/)
        .optional(),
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
  "update.check": {
    input: empty,
    output: z.enum(["current", "ready", "busy", "scheduled"]),
  },
  "update.restart": { input: empty, output: accepted },
  "connection.reconnect": { input: empty, output: accepted },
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
