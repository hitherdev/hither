import { z } from "zod";

import { confirmAgentClaim } from "../../src/server/agents/claim";
import { ApiError } from "../../src/shared/api-error";
import { authConfigured, createAuth } from "./auth.server";

export async function confirmClaim(
  request: Request,
  env: Env
): Promise<Response> {
  try {
    const session = authConfigured(env)
      ? await createAuth(env).api.getSession({ headers: request.headers })
      : null;
    if (!session) {
      throw new ApiError("sign_in_required", 401);
    }
    return await confirmAgentClaim(request, env, session.user.id);
  } catch (error) {
    const status =
      error instanceof ApiError
        ? error.status
        : error instanceof z.ZodError
          ? 400
          : 503;
    return Response.json(
      {
        error: error instanceof ApiError ? error.message : "claim_unavailable",
      },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }
}
