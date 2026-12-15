import { z } from "zod";

import { folderRulesSchema, permissionsSchema } from "./permissions";

/** An MCP server the machine shares, by its helper ID and label. */
export const sharedServerSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200),
});

/**
 * What the person at a machine let its account give other agents without
 * another visit. The helper keeps the authoritative copy and the Worker a
 * mirror; both refuse remote grants beyond it or bound to another revision.
 * `permissions: null` stops remote approvals.
 */
export const sharingSchema = z
  .object({
    /** The Hither account this limit was approved for. */
    account: z.string().min(1).max(200),
    /** Raised on every local change; grants bound to an older one stop. */
    revision: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    permissions: permissionsSchema.nullable(),
    /** Folder rules shared file access keeps; no account edit lifts them. */
    folders: folderRulesSchema,
    /** Selected one by one at the machine; MCP access alone shares none. */
    mcpServers: z.array(sharedServerSchema).max(100),
  })
  .strict();
export type Sharing = z.infer<typeof sharingSchema>;
