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

export async function listCalls(
  env: Env,
  devices: { device_id: string; allowedAgents?: string[] | null }[],
  agentId: string | null,
  limit: number
) {
  const groups = await Promise.all(
    devices.slice(0, 100).map(async ({ device_id, allowedAgents }) => {
      const rows = await env.DEVICES.getByName(device_id).listCalls(
        agentId,
        allowedAgents ?? null
      );
      return rows.map((row) => ({ ...row, device_id }));
    })
  );
  return groups
    .flat()
    .toSorted((a, b) => b.started_at - a.started_at)
    .slice(0, limit)
    .map((row) => ({
      id: requestIdOf(row.id, row.device_id),
      ...(row.kind === "job" ? { jobId: row.id } : {}),
      device_id: row.device_id,
      operation: row.operation,
      status: row.status ?? "unknown",
      started_at: new Date(row.started_at).toISOString(),
      finished_at:
        row.finished_at === null
          ? null
          : new Date(row.finished_at).toISOString(),
    }));
}
