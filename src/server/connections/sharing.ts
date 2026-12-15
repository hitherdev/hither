import { and, eq, exists, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import {
  grants,
  narrowPermissions,
  permissionsSchema,
  withinPermissions,
} from "../../shared/permissions";
import type { Permissions } from "../../shared/permissions";
import type { Sharing } from "../../shared/sharing";
import { database } from "../db/client";
import {
  connections,
  deviceAccounts,
  devices,
  oauthAgents,
} from "../db/schema";
import type { SharedServer } from "../db/schema";
import { connectionsMoved, endConnection } from "./state";

/**
 * Same-account sharing. The person at a machine sets what its account may
 * give other agents; the helper sends that limit here only after approving it
 * locally. The account then connects a new agent to the machine from the
 * Connect screen, within the limit and bound to its revision, with no visit.
 */

/** Grants this account made remotely on the machine, still live. */
function remoteGrants(deviceId: string) {
  return and(
    eq(connections.device_id, deviceId),
    eq(connections.status, "active"),
    isNotNull(connections.trust_revision)
  );
}

/**
 * Mirrors the helper's new limit. Lowering narrows every remote grant now;
 * raising never widens one; stopping ends them all. Each remote grant moves to
 * the new revision, which the helper compares with its own record.
 */
export async function applySharing(
  env: Env,
  deviceId: string,
  sharing: Sharing
): Promise<void> {
  const db = database(env);
  const owner = await db
    .select({
      account_id: deviceAccounts.account_id,
      trust_revision: deviceAccounts.trust_revision,
    })
    .from(deviceAccounts)
    .where(eq(deviceAccounts.device_id, deviceId))
    .get();
  if (!owner || owner.account_id !== sharing.account) {
    throw new ApiError("sharing_account_mismatch", 409);
  }
  if (sharing.revision <= owner.trust_revision) {
    throw new ApiError("sharing_revision_stale", 409);
  }
  const max = sharing.permissions;
  const servers = max?.mcp ? sharing.mcpServers : [];
  const save = db
    .update(deviceAccounts)
    .set({
      shareable_permissions: max,
      shareable_mcp: servers,
      shareable_folders: sharing.folders,
      trust_revision: sharing.revision,
    })
    .where(
      and(
        eq(deviceAccounts.device_id, deviceId),
        eq(deviceAccounts.account_id, sharing.account),
        eq(deviceAccounts.trust_revision, owner.trust_revision)
      )
    );
  if (!max) {
    const [saved] = await db.batch([save]);
    if (saved.meta.changes !== 1) {
      throw new ApiError("sharing_revision_stale", 409);
    }
    await endConnection(env, remoteGrants(deviceId), "revoked", {
      source: "helper_prompt",
    });
    return;
  }
  const rows = await db
    .select({
      id: sql<string>`${connections.id}`,
      permissions: connections.permissions,
      approved: connections.approved_permissions,
      mcp_servers: connections.mcp_servers,
    })
    .from(connections)
    .where(remoteGrants(deviceId))
    .all();
  const shared = new Set(servers.map((server) => server.id));
  const saved = db
    .select({ id: deviceAccounts.device_id })
    .from(deviceAccounts)
    .where(
      and(
        eq(deviceAccounts.device_id, deviceId),
        eq(deviceAccounts.trust_revision, sharing.revision)
      )
    );
  const narrow: BatchItem<"sqlite">[] = rows.map((row) =>
    db
      .update(connections)
      .set({
        permissions: narrowPermissions(max, row.permissions),
        approved_permissions: narrowPermissions(
          max,
          row.approved ?? row.permissions
        ),
        mcp_servers: (row.mcp_servers ?? []).filter((id) => shared.has(id)),
        trust_revision: sharing.revision,
      })
      .where(
        and(
          eq(connections.id, row.id),
          isNotNull(connections.trust_revision),
          exists(saved)
        )
      )
  );
  const [first] = await db.batch([save, ...narrow]);
  if (first.meta.changes !== 1) {
    throw new ApiError("sharing_revision_stale", 409);
  }
  // Running sessions recheck against the new limit.
  const broker = env.DEVICES.getByName(deviceId);
  for (const row of rows) {
    await broker.revokeSessions(row.id);
  }
}

/** The machines this account can connect a new agent to from the Connect screen. */
export interface MachineChoice {
  deviceId: string;
  name: string;
  online: boolean;
  revision: number;
  /** The most this account may give; choose equal or less. */
  permissions: Permissions;
  mcpServers: SharedServer[];
  /** This app's current access there, which signing in again never resets. */
  connected: Permissions | null;
}

function sharedMachines(env: Env, accountId: string) {
  return database(env)
    .select({
      deviceId: sql<string>`${devices.id}`,
      name: devices.name,
      revision: deviceAccounts.trust_revision,
      permissions: deviceAccounts.shareable_permissions,
      mcpServers: deviceAccounts.shareable_mcp,
    })
    .from(deviceAccounts)
    .innerJoin(devices, eq(devices.id, deviceAccounts.device_id))
    .where(
      and(
        eq(deviceAccounts.account_id, accountId),
        isNull(devices.removed_at),
        isNotNull(deviceAccounts.shareable_permissions)
      )
    );
}

export async function machineChoices(
  env: Env,
  accountId: string,
  clientId: string
): Promise<MachineChoice[]> {
  const db = database(env);
  const [machines, existing] = await db.batch([
    sharedMachines(env, accountId),
    db
      .select({
        device_id: connections.device_id,
        permissions: connections.permissions,
      })
      .from(connections)
      .innerJoin(oauthAgents, eq(oauthAgents.agentId, connections.agent_id))
      .where(
        and(
          eq(oauthAgents.userId, accountId),
          eq(oauthAgents.clientId, clientId),
          eq(connections.status, "active")
        )
      ),
  ]);
  return await Promise.all(
    machines.map(async (machine) => ({
      ...machine,
      permissions: machine.permissions!,
      mcpServers: machine.mcpServers ?? [],
      online:
        (await env.DEVICES.getByName(machine.deviceId).readiness()) === "ready",
      connected:
        existing.find((row) => row.device_id === machine.deviceId)
          ?.permissions ?? null,
    }))
  );
}

export const machineSelections = z
  .array(
    z
      .object({
        deviceId: z.uuid(),
        revision: z.int().min(0),
        permissions: permissionsSchema,
        mcpServers: z.array(z.string().min(1).max(200)).max(100),
      })
      .strict()
  )
  .max(20);
export type MachineSelection = z.infer<typeof machineSelections>[number];

/**
 * Checks each selection against the limit the machine set, before the
 * account's consent is recorded. Never widens: an excessive or stale choice
 * is refused, not trimmed.
 */
export async function checkSelections(
  env: Env,
  accountId: string,
  selections: MachineSelection[]
): Promise<MachineSelection[]> {
  if (new Set(selections.map((s) => s.deviceId)).size !== selections.length) {
    throw new ApiError("invalid_machine_selection", 400);
  }
  const machines = await sharedMachines(env, accountId);
  return selections.map((selection) => {
    const machine = machines.find((m) => m.deviceId === selection.deviceId);
    if (!machine) {
      throw new ApiError("machine_not_shared", 403);
    }
    if (machine.revision !== selection.revision) {
      throw new ApiError("machine_limit_changed", 409);
    }
    const chosen = selection.permissions;
    if (!Object.keys(chosen).some((key) => grants(chosen, key as never))) {
      throw new ApiError("invalid_machine_selection", 400);
    }
    const shared = new Set((machine.mcpServers ?? []).map((s) => s.id));
    const servers = chosen.mcp ? [...new Set(selection.mcpServers)] : [];
    if (
      !withinPermissions(machine.permissions!, chosen) ||
      !servers.every((id) => shared.has(id))
    ) {
      throw new ApiError("exceeds_machine_limit", 403);
    }
    return { ...selection, mcpServers: servers };
  });
}

/**
 * Connects the agent to each checked machine, still at the revision the
 * account saw. An existing connection keeps its access; nothing resets it.
 */
export async function grantMachines(
  env: Env,
  accountId: string,
  agentId: string,
  selections: MachineSelection[]
): Promise<void> {
  if (selections.length === 0) {
    return;
  }
  const db = database(env);
  const now = Date.now();
  const inserts = selections.map((selection) => {
    const permissions = JSON.stringify(selection.permissions);
    return db
      .insert(connections)
      .select(
        db
          .select({
            id: sql`${crypto.randomUUID()}`.as("id"),
            agent_id: sql`${agentId}`.as("agent_id"),
            device_id: sql`${selection.deviceId}`.as("device_id"),
            status: sql`'active'`.as("status"),
            created_at: sql`${now}`.as("created_at"),
            approved_at: sql`${now}`.as("approved_at"),
            requested_permissions: sql`${permissions}`.as(
              "requested_permissions"
            ),
            permissions: sql`${permissions}`.as("permissions"),
            approved_permissions: sql`${permissions}`.as(
              "approved_permissions"
            ),
            mcp_servers: sql`${JSON.stringify(selection.mcpServers)}`.as(
              "mcp_servers"
            ),
            trust_revision: sql`${selection.revision}`.as("trust_revision"),
          })
          .from(deviceAccounts)
          .innerJoin(devices, eq(devices.id, deviceAccounts.device_id))
          .where(
            and(
              eq(deviceAccounts.device_id, selection.deviceId),
              eq(deviceAccounts.account_id, accountId),
              eq(deviceAccounts.trust_revision, selection.revision),
              isNotNull(deviceAccounts.shareable_permissions),
              isNull(devices.removed_at)
            )
          )
      )
      .onConflictDoNothing()
      .returning({
        id: connections.id,
        agent_id: connections.agent_id,
        device_id: connections.device_id,
        status: connections.status,
        ended_reason: connections.ended_reason,
      });
  });
  const [first, ...rest] = inserts;
  const created = (await db.batch([first!, ...rest])).flat();
  await connectionsMoved(env, created);
  const connected = await db
    .select({ device_id: connections.device_id })
    .from(connections)
    .where(
      and(
        eq(connections.agent_id, agentId),
        eq(connections.status, "active"),
        inArray(
          connections.device_id,
          selections.map((s) => s.deviceId)
        )
      )
    )
    .all();
  if (connected.length !== selections.length) {
    // The machine changed its limit while the account was choosing.
    throw new ApiError("machine_limit_changed", 409);
  }
}
