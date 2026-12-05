import { z } from "zod";

export const oauthConsent = z.object({
  requestId: z.string(),
  account: z.object({ id: z.string(), email: z.string() }).nullable(),
  clientName: z.string(),
  clientId: z.string(),
  redirectUri: z.url(),
  turnstileSiteKey: z.string().nullable(),
  requestBinding: z.string(),
});
export type OAuthConsent = z.infer<typeof oauthConsent>;
