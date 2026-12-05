import { and, eq, exists, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { clientLabel } from "../../shared/product-events";
import { track } from "../analytics/analytics";
import { claimExpiryMs } from "../connections/timings";
import { database } from "../db/client";
import { toCredentialWire } from "../db/contracts";
import { agents, oauthAgents } from "../db/schema";
import { bearer, body, hash, json, randomToken } from "../http";
import { actorFor } from "./access";
import type { Actor } from "./access";
import { liveIdentityFor } from "./lifecycle";

function claimable(env: Env) {
  const family = database(env)
    .select({ id: oauthAgents.agentId })
    .from(oauthAgents)
    .where(eq(oauthAgents.agentId, agents.id));
  return and(
    eq(agents.kind, "anonymous_oauth"),
    isNull(agents.account_id),
    liveIdentityFor(env),
    exists(family)
  );
}

export async function claimAgent(env: Env, actor: Actor, origin: string) {
  if (actor.kind !== "anonymous_oauth") {
    throw new ApiError("anonymous_oauth_required", 403);
  }
  const key = randomToken();
  const expiresAt = Date.now() + claimExpiryMs;
  const db = database(env);
  const updated = await db
    .update(agents)
    .set({ claim_hash: await hash(key), claim_expires_at: new Date(expiresAt) })
    .where(and(eq(agents.id, actor.agentId), claimable(env)))
    .returning({ id: agents.id })
    .get();
  if (!updated) {
    throw new ApiError("anonymous_oauth_required", 403);
  }
  return toCredentialWire({
    claimUrl: `${origin}/claim#key=${key}`,
    expiresAt,
  });
}
export async function claimAgentRoute(
  request: Request,
  env: Env
): Promise<Response> {
  z.object({})
    .strict()
    .parse(await body(request));
  return json(
    await claimAgent(
      env,
      await actorFor(request, env),
      new URL(request.url).origin
    ),
    201
  );
}
export async function viewAgentClaim(
  request: Request,
  env: Env
): Promise<Response> {
  const key = z.string().min(1).max(200).safeParse(bearer(request));
  if (!key.success) {
    throw new ApiError("claim_unavailable", 410);
  }
  const row = await database(env)
    .select({ agentId: agents.id, name: agents.name })
    .from(agents)
    .where(
      and(
        eq(agents.claim_hash, await hash(key.data)),
        gt(agents.claim_expires_at, new Date()),
        claimable(env)
      )
    )
    .get();
  if (!row) {
    throw new ApiError("claim_unavailable", 410);
  }
  return json(row);
}
export async function confirmAgentClaim(
  request: Request,
  env: Env,
  accountId: string
): Promise<Response> {
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new ApiError("origin_required", 403);
  }
  const { key } = z
    .object({ key: z.string().min(1).max(200) })
    .strict()
    .parse(await body(request));
  const claimHash = await hash(key);
  const db = database(env);
  const updated = await db
    .update(agents)
    .set({
      kind: "account",
      account_id: accountId,
      claim_hash: null,
      claim_expires_at: null,
      idle_since: null,
    })
    .where(
      and(
        eq(agents.claim_hash, claimHash),
        gt(agents.claim_expires_at, new Date()),
        claimable(env)
      )
    )
    .returning({ id: agents.id, client: agents.client_name })
    .get();
  if (!updated?.id) {
    throw new ApiError("claim_unavailable", 410);
  }
  const agentId = updated.id;
  await db
    .insert(oauthAgents)
    .select(
      db
        .select({
          userId: sql`${accountId}`.as("userId"),
          clientId: oauthAgents.clientId,
          agentId: oauthAgents.agentId,
        })
        .from(oauthAgents)
        .where(eq(oauthAgents.agentId, agentId))
    )
    .onConflictDoUpdate({
      target: [oauthAgents.userId, oauthAgents.clientId],
      set: { agentId: sql`excluded.agent_id` },
      setWhere: sql`${oauthAgents.agentId} != excluded.agent_id`,
    });
  track(env, [
    {
      purpose: "agent",
      id: agentId,
      data: { event: "agent_claimed", client: clientLabel(updated.client) },
    },
  ]);
  return json({ agentId, claimed: true });
}
