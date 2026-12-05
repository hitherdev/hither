import { lt, sql } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import { database } from "../db/client";
import { connectionRequestLimits } from "../db/schema";

export function agentLabel(name: string): string | null {
  // OAuth metadata is an unverified label, and cannot add lines to a local approval prompt.
  return (
    name
      // oxlint-disable-next-line no-control-regex -- Local prompts cannot contain control characters from client metadata.
      .replaceAll(/[\u0000-\u001F\u007F]/g, "")
      .trim()
      .slice(0, 80) || null
  );
}

export async function limitCreation(
  env: Env,
  namespace: string,
  requester: string,
  maximum: number,
  globalMaximum?: number
): Promise<void> {
  const now = Date.now();
  const window = Math.floor(now / 3_600_000);
  // The requester's own limit runs first, so a blocked requester stops
  // before it spends the shared budget.
  const limits: [string, number][] = [[requester, maximum]];
  if (globalMaximum !== undefined) {
    limits.push(["global", globalMaximum]);
  }
  for (const [key, cap] of limits) {
    const row = await database(env)
      .insert(connectionRequestLimits)
      .values({
        key: `${namespace}:${window}:${key}`,
        count: 1,
        expires_at: new Date(now + 7_200_000),
      })
      .onConflictDoUpdate({
        target: connectionRequestLimits.key,
        set: { count: sql`${connectionRequestLimits.count}+1` },
        setWhere: lt(connectionRequestLimits.count, cap),
      })
      .returning({ count: connectionRequestLimits.count })
      .get();
    if (!row) {
      throw new ApiError("connection_rate_limited", 429);
    }
  }
}
