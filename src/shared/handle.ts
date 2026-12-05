import { z } from "zod";

/**
 * `<deviceId>.<requestId>` is the shared handle for call logs, jobs, helper
 * journal entries, and Terminal sessions. The prefix only routes; server and
 * helper still enforce authorization independently.
 */
export function callId(deviceId: string, requestId: string): string {
  return `${deviceId}.${requestId}`;
}

const uuidLength = 36;

export function parseCallId(
  id: string
): { deviceId: string; requestId: string } | null {
  const deviceId = id.slice(0, uuidLength);
  const requestId = id.slice(uuidLength + 1);
  if (
    id[uuidLength] !== "." ||
    !z.uuid().safeParse(deviceId).success ||
    requestId.length < 1 ||
    requestId.length > 100
  ) {
    return null;
  }
  return { deviceId, requestId };
}

export const callHandle = z
  .string()
  .max(uuidLength + 101)
  .regex(/^[0-9a-f-]{36}\.\S+$/i)
  .refine((id) => parseCallId(id) !== null);

const uuid = z.uuid();

/**
 * A transfer's ID is the call ID of the request that started it, with a UUID
 * request ID. Stricter than `callHandle`, because the helper puts it in a
 * temporary file name beside the destination.
 */
export const transferHandle = z
  .string()
  .length(uuidLength * 2 + 1)
  .refine((id) => {
    const parsed = parseCallId(id);
    return parsed !== null && uuid.safeParse(parsed.requestId).success;
  }, "Expected a transferId returned by transfer.");
