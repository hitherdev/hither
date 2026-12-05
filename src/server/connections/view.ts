import { z } from "zod";

import { permissionsSchema } from "../../shared/permissions";

const setupState = z.enum([
  "waiting_for_approval",
  "waiting_for_agent",
  "waiting_for_helper",
  "connected",
  "offline",
  "revoked",
  "expired",
]);

export const connectionView = z.object({
  requestId: z.string(),
  /** The setup page's analytics identity; not the connection ID. */
  analyticsId: z.string(),
  connectionId: z.string(),
  status: z.enum(["pending", "active", "ended"]),
  setupStep: z.enum(["run_setup", "awaiting_local_approval"]),
  agentName: z.string(),
  state: setupState,
  deviceName: z.string().nullable(),
  accessExpiresAt: z.number().nullable(),
  claimUntil: z.number().nullable().optional(),
  claimAvailable: z.boolean().optional(),
  setupCode: z.string().optional(),
  installCommand: z.string().optional(),
  windowsInstallCommand: z.string().optional(),
  temporary: z.boolean().optional(),
  permissions: permissionsSchema,
  requestedPermissions: permissionsSchema,
});
export type ConnectionView = z.infer<typeof connectionView>;
export type ConnectionState = ConnectionView["state"];

/** Revoked and expired are final: nothing moves a connection out of them. */
export function connectionEnded(state: string | undefined): boolean {
  return state === "revoked" || state === "expired";
}
