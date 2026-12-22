import { ApiError } from "../shared/api-error";
import { requestIdOf } from "./jobs/handle";

/** A call-log row with its status: the job's while it exists, else the log's. */
export interface CallRow {
  id: string;
  agent_id: string;
  operation: string;
  kind: "direct" | "job";
  status: string | null;
  started_at: number;
  finished_at: number | null;
}

/** The caller's own call, or null if none has this ID. */
export function resolveCall(
  id: string,
  agentId: string,
  row: CallRow | null
): CallRow | null {
  if (row && row.agent_id !== agentId) {
    throw new ApiError(
      row.kind === "job" ? "job_not_found" : "operation_not_found",
      404
    );
  }
  return row?.id === id ? row : null;
}

/** Where a page of history continues: strictly older than this call. */
export interface CallCursor {
  /** started_at, epoch ms. */
  at: number;
  /** The broker's call ID. */
  id: string;
}

interface DeviceCalls {
  device_id: string;
  allowedAgents?: string[] | null;
}

/** The newest calls across computers, each carrying the broker's ordering key. */
async function newestCalls(
  env: Env,
  devices: DeviceCalls[],
  agentId: string | null,
  limit: number,
  before: CallCursor | null = null
) {
  const groups = await Promise.all(
    devices.slice(0, 100).map(async ({ device_id, allowedAgents }) => {
      const rows = await env.DEVICES.getByName(device_id).listCalls(
        agentId,
        allowedAgents ?? null,
        limit,
        before
      );
      return rows.map((row) => ({ ...row, device_id }));
    })
  );
  return groups
    .flat()
    .toSorted(
      (a, b) =>
        b.started_at - a.started_at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    )
    .slice(0, limit);
}

function publicCall(row: CallRow & { device_id: string }) {
  return {
    id: requestIdOf(row.id, row.device_id),
    ...(row.kind === "job" ? { jobId: row.id } : {}),
    device_id: row.device_id,
    operation: row.operation,
    status: row.status ?? "unknown",
    started_at: new Date(row.started_at).toISOString(),
    finished_at:
      row.finished_at === null ? null : new Date(row.finished_at).toISOString(),
  };
}

export async function listCalls(
  env: Env,
  devices: DeviceCalls[],
  agentId: string | null,
  limit: number
) {
  return (await newestCalls(env, devices, agentId, limit)).map(publicCall);
}

/**
 * One page of the dashboard's history: each call with the agent that made
 * it, and where the next older page starts, or null at the end.
 */
export async function pageCalls(
  env: Env,
  devices: DeviceCalls[],
  limit: number,
  before: CallCursor | null
) {
  const rows = await newestCalls(env, devices, null, limit + 1, before);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: page.map((row) => ({
      ...publicCall(row),
      agent_id: row.agent_id,
    })),
    next:
      rows.length > limit && last ? { at: last.started_at, id: last.id } : null,
  };
}
