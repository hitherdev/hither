import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  sql,
} from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import { noFolderRules } from "../../shared/permissions";
import { pageCalls } from "../calls";
import type { CallCursor } from "../calls";
import { database } from "../db/client";
import {
  toConsoleDevice,
  toConsoleAgent,
  toConsoleGrant,
  toConsoleEnrollment,
} from "../db/contracts";
import {
  agents as agentTable,
  devices as computerTable,
  deviceAccounts,
  connections,
  deviceFolders,
  connectionFolders,
  deviceEnrollments,
} from "../db/schema";
import type { WebhookEntry } from "../db/schema";
import { body, json } from "../http";
import { reconnectAgent, revokeAgent } from "./agents";
import { activityCursor, activityPageSize } from "./contracts";
import type {
  ActivityPage,
  AgentWebhookHost,
  ConsoleAction,
  ConsoleData,
} from "./contracts";
import { startEnrollment, enrollmentStatus, deviceSettings } from "./devices";
import {
  addFolder,
  changePermissions,
  disconnectAgent,
  disconnectDevice,
} from "./permissions";

/**
 * Every snapshot read goes to D1 in one batch. Each separate query costs a
 * round trip to the database's region, and from distant Cloudflare locations
 * a dozen sequential queries took tens of seconds.
 */
export async function consoleSnapshot(
  env: Env,
  accountId: string
): Promise<ConsoleData> {
  const [
    devices,
    reached,
    agents,
    folders,
    liveGrants,
    endedGrants,
    rules,
    enrollments,
  ] = await database(env).batch(snapshotQueries(env, accountId));
  const listed = [
    ...devices.map((d) => ({ ...d, owned: true })),
    ...reached
      .filter((r) => !devices.some((d) => d.id === r.id))
      .map((r) => ({
        ...r,
        permissions: null,
        sharing: null,
        sharing_mcp: null,
        sharing_folders: null,
        owned: false,
      })),
  ];
  const presence = await Promise.all(
    listed.map(async (d) => await env.DEVICES.getByName(d.id).presence())
  );
  return {
    devices: listed.map(
      ({ sharing, sharing_mcp, sharing_folders: _folders, ...d }, i) => ({
        ...toConsoleDevice(d),
        sharing: sharing
          ? { permissions: sharing, mcpServers: sharing_mcp ?? [] }
          : null,
        online: presence[i]?.online ?? false,
        connected_at: presence[i]?.connectedAt ?? null,
      })
    ),
    agents: agents.map(({ event_webhooks, ...agent }) => ({
      ...toConsoleAgent(agent),
      webhooks: agent.revoked_at ? [] : webhookHosts(event_webhooks ?? []),
    })),
    folders,
    grants: [...liveGrants, ...endedGrants].map(
      ({ approved_folders, ...grant }) => {
        // The same bound the Worker checks an edit against.
        const sharing = listed.find((d) => d.id === grant.device_id);
        const limit = grant.remote
          ? sharing?.sharing && {
              permissions: sharing.sharing,
              ...(sharing.sharing_folders ?? noFolderRules),
            }
          : grant.approved_permissions && {
              permissions: grant.approved_permissions,
              ...approved_folders,
            };
        return { ...toConsoleGrant(grant), folder_limit: limit ?? null };
      }
    ),
    rules,
    enrollments: enrollments.map(toConsoleEnrollment),
  };
}

/**
 * A page of history, newest first, across every computer the account
 * manages or its agents used. On a computer the account doesn't manage,
 * only its own agents' calls show. Loaded only where history is shown.
 */
export async function consoleActivity(
  env: Env,
  accountId: string,
  before: CallCursor | null = null,
  limit = activityPageSize
): Promise<ActivityPage> {
  const [accountUsers, activityDevices] = await database(env).batch(
    activityQueries(env, accountId)
  );
  return await pageCalls(
    env,
    activityDevices.map((d) => ({
      device_id: d.device_id,
      allowedAgents: d.owned ? null : accountUsers.map((u) => u.agent_id),
    })),
    limit,
    before
  );
}

/** Groups an agent's live webhook subscriptions by host; expired ones drop out here. */
function webhookHosts(entries: WebhookEntry[], now = Date.now()) {
  const hosts = new Map<string, AgentWebhookHost>();
  for (const { host, expiresAt } of entries) {
    if (expiresAt <= now) {
      continue;
    }
    const seen = hosts.get(host);
    hosts.set(host, {
      host,
      count: (seen?.count ?? 0) + 1,
      expiresAt: Math.max(seen?.expiresAt ?? 0, expiresAt),
    });
  }
  return [...hosts.values()];
}

function snapshotQueries(env: Env, accountId: string) {
  const db = database(env);
  const live = and(
    inArray(connections.status, ["pending", "active"]),
    or(
      isNull(connections.access_expires_at),
      gt(connections.access_expires_at, new Date())
    )
  );
  const devices = db
    .select({
      id: sql<string>`${computerTable.id}`,
      name: computerTable.name,
      protocol: computerTable.protocol,
      last_seen_at: computerTable.last_seen_at,
      notify_agents: computerTable.notify_agents,
      permissions: deviceAccounts.permissions,
      sharing: deviceAccounts.shareable_permissions,
      sharing_mcp: deviceAccounts.shareable_mcp,
      sharing_folders: deviceAccounts.shareable_folders,
    })
    .from(deviceAccounts)
    .innerJoin(computerTable, eq(computerTable.id, deviceAccounts.device_id))
    .where(
      and(
        eq(deviceAccounts.account_id, accountId),
        isNull(computerTable.removed_at)
      )
    )
    .orderBy(desc(deviceAccounts.created_at))
    .limit(100);
  // Computers the account's agents hold a live connection to. A person who
  // approves their own agent locally never enrolls that computer, yet it is
  // the computer they expect to see. Listing it grants no management rights.
  const reached = db
    .selectDistinct({
      id: sql<string>`${computerTable.id}`,
      name: computerTable.name,
      protocol: computerTable.protocol,
      last_seen_at: computerTable.last_seen_at,
      notify_agents: computerTable.notify_agents,
    })
    .from(connections)
    .innerJoin(computerTable, eq(computerTable.id, connections.device_id))
    .innerJoin(agentTable, eq(agentTable.id, connections.agent_id))
    .where(
      and(
        eq(agentTable.account_id, accountId),
        live,
        isNull(computerTable.removed_at)
      )
    )
    .limit(100);
  const agents = db
    .select({
      id: sql<string>`${agentTable.id}`,
      name: agentTable.name,
      source: agentTable.source,
      client_name: agentTable.client_name,
      last_seen_at: agentTable.last_seen_at,
      revoked_at: agentTable.revoked_at,
      event_webhooks: agentTable.event_webhooks,
    })
    .from(agentTable)
    .where(eq(agentTable.account_id, accountId))
    .orderBy(desc(agentTable.created_at))
    .limit(100);
  const folders = db
    .select({
      id: sql<string>`${deviceFolders.id}`,
      device_id: deviceFolders.device_id,
      name: deviceFolders.name,
      path: deviceFolders.path,
    })
    .from(deviceFolders)
    .innerJoin(
      deviceAccounts,
      eq(deviceAccounts.device_id, deviceFolders.device_id)
    )
    .where(eq(deviceAccounts.account_id, accountId));
  const connectionFields = {
    id: sql<string>`${connections.id}`.as("id"),
    device_id: connections.device_id,
    status: connections.status,
    revoked_at: sql<
      string | null
    >`CASE WHEN ${connections.status}='ended' THEN CAST(${connections.ended_at} AS TEXT) ELSE NULL END`,
    expires_at: connections.access_expires_at,
    agent_name: agentTable.name,
    agent_id: sql<string>`${agentTable.id}`.as("agent_id"),
    permissions: connections.permissions,
    approved_permissions: connections.approved_permissions,
    approved_folders: connections.approved_folders,
    remote: sql<boolean>`${connections.trust_revision} IS NOT NULL`.mapWith(
      Boolean
    ),
  };
  const { connectionOwner } = accountConnections(db, accountId);
  const liveGrants = db
    .select(connectionFields)
    .from(connections)
    .innerJoin(agentTable, eq(agentTable.id, connections.agent_id))
    .where(and(connectionOwner, live))
    .orderBy(desc(connections.created_at), desc(connections.id));
  const endedGrants = db
    .select(connectionFields)
    .from(connections)
    .innerJoin(agentTable, eq(agentTable.id, connections.agent_id))
    .where(
      and(
        connectionOwner,
        eq(connections.status, "ended"),
        isNotNull(connections.device_id)
      )
    )
    .orderBy(desc(connections.created_at), desc(connections.id))
    .limit(200);
  const rules = db
    .select({
      grant_id: connectionFolders.connection_id,
      folder_id: connectionFolders.folder_id,
      mode: connectionFolders.mode,
    })
    .from(connectionFolders)
    .innerJoin(connections, eq(connections.id, connectionFolders.connection_id))
    .innerJoin(
      deviceAccounts,
      eq(deviceAccounts.device_id, connections.device_id)
    )
    .where(eq(deviceAccounts.account_id, accountId));
  const enrollments = db
    .select({
      id: sql<string>`${deviceEnrollments.id}`,
      device_id: deviceEnrollments.device_id,
      expires_at: deviceEnrollments.expires_at,
      used_at: deviceEnrollments.used_at,
    })
    .from(deviceEnrollments)
    .where(
      and(
        eq(deviceEnrollments.account_id, accountId),
        gt(deviceEnrollments.expires_at, new Date())
      )
    )
    .orderBy(desc(deviceEnrollments.expires_at))
    .limit(5);
  return [
    devices,
    reached,
    agents,
    folders,
    liveGrants,
    endedGrants,
    rules,
    enrollments,
  ] as const;
}

/** Start with the account's agents and machines so both connection indexes apply. */
function accountConnections(
  db: ReturnType<typeof database>,
  accountId: string
) {
  const accountUsers = db
    .select({ agent_id: sql<string>`${agentTable.id}` })
    .from(agentTable)
    .where(eq(agentTable.account_id, accountId));
  const machines = db
    .select({ device_id: deviceAccounts.device_id })
    .from(deviceAccounts)
    .where(eq(deviceAccounts.account_id, accountId));
  const owned = inArray(connections.device_id, machines);
  return {
    accountUsers,
    owned,
    connectionOwner: or(inArray(connections.agent_id, accountUsers), owned),
  };
}

function activityQueries(env: Env, accountId: string) {
  const db = database(env);
  const { accountUsers, owned, connectionOwner } = accountConnections(
    db,
    accountId
  );
  const activityDevices = db
    .select({
      device_id: sql<string>`${connections.device_id}`,
      owned: sql<number>`${owned}`,
    })
    .from(connections)
    .where(and(isNotNull(connections.device_id), connectionOwner))
    .groupBy(connections.device_id)
    .orderBy(desc(max(connections.created_at)))
    .limit(100);
  return [accountUsers, activityDevices] as const;
}
const actions = {
  enrollment: async (env, id, _input, origin) =>
    await startEnrollment(env, id, origin),
  "enrollment-status": enrollmentStatus,
  device: deviceSettings,
  "revoke-agent": revokeAgent,
  "reconnect-agent": reconnectAgent,
  folder: addFolder,
  permissions: changePermissions,
  disconnect: disconnectAgent,
  "disconnect-device": disconnectDevice,
} satisfies Record<
  ConsoleAction,
  (
    env: Env,
    accountId: string,
    input: unknown,
    origin: string
  ) => Promise<unknown>
>;
export type ConsoleResult<A extends ConsoleAction> = Awaited<
  ReturnType<(typeof actions)[A]>
>;

export async function consoleRoute(
  request: Request,
  env: Env,
  accountId: string
) {
  if (request.method === "GET") {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/activity")) {
      return json(
        await consoleActivity(
          env,
          accountId,
          activityCursor(url.searchParams.get("before"))
        )
      );
    }
    return json(await consoleSnapshot(env, accountId));
  }
  if (request.method !== "POST") {
    throw new ApiError("method_not_allowed", 405);
  }
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) {
    throw new ApiError("origin_required", 403);
  }
  const name = url.pathname.split("/").pop() ?? "";
  if (!Object.hasOwn(actions, name)) {
    throw new ApiError("not_found", 404);
  }
  const action = actions[name as ConsoleAction];
  return json(await action(env, accountId, await body(request), url.origin));
}
