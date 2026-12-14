import { z } from "zod";

import { permissionsSchema } from "../../shared/permissions";
import { sharedServerSchema } from "../../shared/sharing";

export const oauthConsent = z.object({
  requestId: z.string(),
  account: z.object({ id: z.string(), email: z.string() }).nullable(),
  clientName: z.string(),
  clientId: z.string(),
  redirectUri: z.url(),
  turnstileSiteKey: z.string().nullable(),
  requestBinding: z.string(),
  /** Machines this account may connect the app to, each within its limit. */
  machines: z.array(
    z.object({
      deviceId: z.string(),
      name: z.string(),
      online: z.boolean(),
      revision: z.number(),
      permissions: permissionsSchema,
      mcpServers: z.array(sharedServerSchema),
      connected: permissionsSchema.nullable(),
    })
  ),
});
export type OAuthConsent = z.infer<typeof oauthConsent>;
