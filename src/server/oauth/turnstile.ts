import { z } from "zod";

import { oauthBody } from "./body";
import { OAuthError } from "./errors";

const validation = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  cdata: z.string().optional(),
});
export async function verifyTurnstile(
  request: Request,
  env: Env,
  input: URLSearchParams,
  binding: string
): Promise<void> {
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY) {
    throw new OAuthError(
      "turnstile_unavailable",
      "temporarily_unavailable",
      503
    );
  }
  const token = z
    .string()
    .min(1)
    .max(2048)
    .safeParse(input.get("cf-turnstile-response"));
  if (!token.success) {
    throw new OAuthError("turnstile_failed", "access_denied", 403);
  }
  const fields = new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY,
    response: token.data,
  });
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) {
    fields.set("remoteip", ip);
  }
  const result = await verifyChallenge(fields);
  if (
    !result.success ||
    result.hostname !== new URL(request.url).hostname ||
    result.action !== "oauth_anonymous" ||
    result.cdata !== binding
  ) {
    throw new OAuthError("turnstile_failed", "access_denied", 403);
  }
}
async function verifyChallenge(fields: URLSearchParams) {
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: fields,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!response.ok) {
      throw new Error("turnstile_unavailable");
    }
    return validation.parse(
      JSON.parse(await oauthBody(response, 5120)) as unknown
    );
  } catch {
    throw new OAuthError(
      "turnstile_unavailable",
      "temporarily_unavailable",
      503
    );
  }
}
