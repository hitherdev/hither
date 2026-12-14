import { z } from "zod";

import { permissionsSchema } from "../../shared/permissions";
import type { FolderRules, Permissions } from "../../shared/permissions";

export interface Device {
  id: string;
  name: string;
  protocol: number;
  online: boolean;
  /** Epoch ms when the helper's current socket connected; null while offline or unknown. */
  connected_at: number | null;
  /** UTC "YYYY-MM-DD HH:MM:SS". */
  last_seen_at: string | null;
  /** False for a computer seen only through the account's agents. */
  owned: boolean;
  permissions: Permissions | null;
  notify_agents: boolean;
  /**
   * What the person at the machine lets this account give other agents from
   * the Connect screen; null when it may give none. Changed only there.
   */
  sharing: {
    permissions: Permissions;
    mcpServers: { id: string; name: string }[];
  } | null;
}
export interface AgentWebhookHost {
  host: string;
  count: number;
  expiresAt: number;
}
export interface Agent {
  id: string;
  name: string;
  source: string;
  client_name: string | null;
  last_seen_at: number | null;
  revoked_at: number | null;
  webhooks: AgentWebhookHost[];
}
export interface Folder {
  id: string;
  device_id: string;
  name: string;
  path: string;
}
export interface Grant {
  id: string;
  device_id: string | null;
  agent_id: string | null;
  agent_name: string;
  status: "pending" | "active" | "ended";
  revoked_at: string | null;
  expires_at: number | null;
  permissions: Permissions | null;
  /** What the person approved at the machine; dashboard edits stay within it. */
  approved_permissions: Permissions | null;
  /** Connected by this account within the machine's sharing limit, not at the machine. */
  remote: boolean;
  /**
   * The folder rules, as paths, that edits here stay within: those approved
   * at the machine, or for a remote grant the machine's sharing limit.
   */
  folder_limit: ({ permissions: Permissions } & FolderRules) | null;
}
export interface Rule {
  grant_id: string;
  folder_id: string;
  mode: "allow" | "block";
}
export interface ConsoleData {
  devices: Device[];
  agents: Agent[];
  folders: Folder[];
  grants: Grant[];
  rules: Rule[];
  activity: {
    id: string;
    device_id: string;
    operation: string;
    status: string;
    started_at: string;
  }[];
  enrollments: { id: string; device_id: string | null; expires_at: number }[];
}
export interface Enrollment {
  setupCode?: string;
  id: string;
  code: string;
  expiresAt: number;
  installCommand: string;
  windowsInstallCommand: string;
  existingCommand: string;
}
const permissionInput = z.object({
  permissions: permissionsSchema,
  allow: z.array(z.uuid()).max(100),
  block: z.array(z.uuid()).max(100),
});
export type PermissionSettings = z.input<typeof permissionInput>;
export const consoleInputs = {
  enrollment: z.object({}).strict(),
  "enrollment-status": z.object({ id: z.uuid() }).strict(),
  device: z
    .object({
      deviceId: z.uuid(),
      permissions: permissionsSchema.optional(),
      notifyAgents: z.boolean().optional(),
    })
    .strict(),
  "revoke-agent": z.object({ agentId: z.uuid() }).strict(),
  "reconnect-agent": z.object({ agentId: z.uuid() }).strict(),
  folder: z
    .object({
      deviceId: z.uuid(),
      name: z.string().trim().min(1).max(80),
      path: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .regex(/^(\/|~\/|[A-Za-z]:[\\/])/)
        .refine((p) => !p.includes("\0")),
    })
    .strict(),
  permissions: permissionInput.extend({ grantId: z.uuid() }).strict(),
  disconnect: z.object({ grantId: z.uuid() }).strict(),
  "disconnect-device": z.object({ deviceId: z.uuid() }).strict(),
};
export type ConsoleAction = keyof typeof consoleInputs;
export type ConsoleInput<A extends ConsoleAction> = z.input<
  (typeof consoleInputs)[A]
>;
