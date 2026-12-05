import type { OperationProgress, OperationReply } from "../../shared/protocol";

/** The caller's request ID, for call logs read back to agents. */
export function requestIdOf(id: string, deviceId: string): string {
  return id.startsWith(`${deviceId}.`) ? id.slice(deviceId.length + 1) : id;
}

/** The answer for a call that is still running: wait on it with jobs. */
export function jobHandleReply(
  id: string,
  progress?: OperationProgress | null
): OperationReply {
  return {
    id,
    ok: true,
    result: {
      status: progress?.status ?? "running",
      jobId: id,
      reason: progress?.reason,
      path: progress?.path,
    },
  };
}
