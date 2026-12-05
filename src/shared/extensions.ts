import { z } from "zod";

const extensionConnection = z.object({
  connectionId: z.uuid(),
  agentName: z.string().min(1).max(80),
  accountName: z.string().min(1).max(320),
  expiresAt: z.number(),
  requestedAt: z.number().nullable(),
});
export type ExtensionConnection = z.infer<typeof extensionConnection>;
export const extensionList = z.object({
  connections: z.array(extensionConnection).max(100),
});
export const extensionNotice = z.object({
  type: z.literal("connections.extensions"),
  connections: extensionList.shape.connections,
});
export function extensionPrompt(connection: ExtensionConnection): string {
  if (connection.requestedAt === null) {
    return `Keep access for ${connection.agentName} (${connection.accountName}) on this computer until you remove it?`;
  }
  return `${connection.agentName} (${connection.accountName}) wants to keep access to this computer until you remove it.`;
}
