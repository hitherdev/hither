import { z } from "zod";

import { knownOperationError } from "../operation-errors";

const eventNames = [
  "job.settled",
  "transfer.settled",
  "connection.changed",
] as const;

export type EventName = (typeof eventNames)[number];

const eventNameSet = new Set<string>(eventNames);

export function isEventName(value: string): value is EventName {
  return eventNameSet.has(value);
}

const filterSchema = z
  .object({
    deviceIds: z.array(z.uuid()).min(1).max(100).optional(),
  })
  .strict();

export interface EventFilter {
  deviceIds?: string[];
}

export function parseEventArguments(
  input: unknown
): { filter: EventFilter; canonicalJson: string } | null {
  const parsed = filterSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return null;
  }
  const deviceIds = parsed.data.deviceIds
    ? [...new Set(parsed.data.deviceIds)].toSorted()
    : undefined;
  const filter: EventFilter = deviceIds ? { deviceIds } : {};
  return { filter, canonicalJson: JSON.stringify(filter) };
}

export function matchesEventFilter(
  event: { type: string; device_id: string | null },
  name: string,
  filter: EventFilter
): boolean {
  if (event.type !== name) {
    return false;
  }
  if (!filter.deviceIds) {
    return true;
  }
  return event.device_id !== null && filter.deviceIds.includes(event.device_id);
}

/** Keeps only fixed lowercase machine codes so raw errors never leave Hither. */
export function sanitizeErrorCode(
  code: string | null | undefined
): string | null {
  if (!code) {
    return null;
  }
  return knownOperationError(code) ? code : "operation_failed";
}

export type EventDataValue = string | number | boolean | null;
export type EventData = Record<string, EventDataValue>;

export interface PendingEvent {
  eventKey: string;
  type: EventName;
  connectionId: string | null;
  deviceId: string | null;
  occurredAt: number;
  data: EventData;
}

const filterJsonSchema = {
  type: "object",
  properties: {
    deviceIds: {
      type: "array",
      items: { type: "string", format: "uuid" },
      minItems: 1,
      maxItems: 100,
    },
  },
  additionalProperties: false,
} as const;

const textField = { type: "string" } as const;
const nullableText = { type: ["string", "null"] } as const;

/** Describe the data clients receive without loading any event history. */
function payloadSchema(
  fields: Record<string, typeof textField | typeof nullableText>
) {
  const properties = { deviceId: nullableText, status: textField, ...fields };
  return { type: "object", properties, required: Object.keys(properties) };
}

export function eventDescriptors(delivery: readonly ("poll" | "webhook")[]) {
  return [
    {
      name: "job.settled" as const,
      title: "Background job settled",
      description:
        "Fires when a queued or adopted background job finishes, fails, cancels, expires, or becomes outcome_unknown.",
      delivery: [...delivery],
      inputSchema: filterJsonSchema,
      payloadSchema: payloadSchema({
        jobId: textField,
        operation: textField,
        errorCode: nullableText,
      }),
    },
    {
      name: "transfer.settled" as const,
      title: "File transfer settled",
      description:
        "Fires when an export becomes ready to download or a transfer completes, fails, cancels, or expires before ready.",
      delivery: [...delivery],
      inputSchema: filterJsonSchema,
      payloadSchema: payloadSchema({
        transferHandle: textField,
        direction: textField,
        errorCode: nullableText,
      }),
    },
    {
      name: "connection.changed" as const,
      title: "Computer connection changed",
      description:
        "Fires when a computer connection is approved, extended, or ends.",
      delivery: [...delivery],
      inputSchema: filterJsonSchema,
      payloadSchema: payloadSchema({
        connectionId: textField,
        reason: textField,
      }),
    },
  ];
}

const cursorPattern = /^ev1\.([0-9a-f]{16})\.(0|[1-9][0-9]*)$/;

export function formatCursor(epoch: string, seq: number): string {
  return `ev1.${epoch}.${seq}`;
}

export function parseCursor(
  cursor: string
): { epoch: string; seq: number } | null {
  const match = cursorPattern.exec(cursor);
  if (!match) {
    return null;
  }
  const seq = Number(match[2]);
  if (!Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  return { epoch: match[1]!, seq };
}
