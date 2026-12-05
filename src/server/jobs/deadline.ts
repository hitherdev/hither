import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { defaultQueueWaitMs, maxQueueWaitMs, minQueueWaitMs } from "./timings";

export const waitFields = {
  expiresInSeconds: z
    .number()
    .int()
    .min(minQueueWaitMs / 1000)
    .max(maxQueueWaitMs / 1000)
    .optional(),
  waitUntil: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("Start deadline as a duration, clock time or ISO timestamp.")
    .optional(),
  timeZone: z.string().trim().min(1).max(64).optional(),
};

interface WaitInput {
  expiresInSeconds?: number;
  waitUntil?: string;
  timeZone?: string;
}

/** Returns the absolute deadline in milliseconds, before access limits apply. */
export function waitDeadline(input: WaitInput, now = Date.now()): number {
  if (input.expiresInSeconds !== undefined && input.waitUntil !== undefined) {
    throw new ApiError("choose_expires_in_or_wait_until", 400);
  }
  const deadline = input.waitUntil
    ? parseWaitUntil(input.waitUntil, input.timeZone ?? "UTC", now)
    : now + (input.expiresInSeconds ?? defaultQueueWaitMs / 1000) * 1000;
  if (deadline < now + minQueueWaitMs || deadline > now + maxQueueWaitMs) {
    throw new ApiError("wait_outside_12_hours", 400);
  }
  return deadline;
}

function parseWaitUntil(text: string, timeZone: string, now: number) {
  const value = text.toLowerCase().replace(/^in\s+/, "");
  const duration = parseDuration(value);
  if (duration !== null) {
    return now + duration;
  }
  const clock = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(value);
  if (clock) {
    return nextClockTime(clock, timeZone, now);
  }
  const absolute = /^\d{4}-\d{2}-\d{2}t.*(z|[+-]\d{2}:?\d{2})$/.test(value)
    ? Date.parse(text)
    : Number.NaN;
  if (Number.isNaN(absolute)) {
    throw new ApiError("unreadable_wait_until", 400);
  }
  return absolute;
}

const units: Record<string, number> = {
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
};

const compact = (text: string) => text.replaceAll(/\s+|\band\b/g, "");

function parseDuration(value: string): number | null {
  const parts = [...value.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)];
  const consumed = parts.map((part) => part[0]).join("");
  if (!parts.length || compact(consumed) !== compact(value)) {
    return null;
  }
  let total = 0;
  for (const [, amount, unit] of parts) {
    const multiplier = unit ? units[unit] : undefined;
    if (multiplier === undefined) {
      return null;
    }
    total += Number(amount) * multiplier;
  }
  return Math.round(total);
}

function nextClockTime(clock: RegExpExecArray, timeZone: string, now: number) {
  const hour = to24Hour(Number(clock[1]), clock[3]);
  const minute = Number(clock[2] ?? 0);
  if (hour > 23 || minute > 59) {
    throw new ApiError("unreadable_wait_until", 400);
  }
  const today = zonedParts(now, timeZone);
  const candidate = zonedTime(today, hour, minute, timeZone);
  return candidate > now ? candidate : candidate + 86_400_000;
}

function to24Hour(hour: number, meridiem: string | undefined) {
  if (!meridiem) {
    return hour;
  }
  if (hour < 1 || hour > 12) {
    throw new ApiError("unreadable_wait_until", 400);
  }
  return (hour % 12) + (meridiem === "pm" ? 12 : 0);
}

function zonedParts(at: number, timeZone: string) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
  } catch {
    throw new ApiError("unknown_time_zone", 400);
  }
  const parts = Object.fromEntries(
    format.formatToParts(at).map((part) => [part.type, Number(part.value)])
  );
  return parts as Record<"year" | "month" | "day" | "hour" | "minute", number>;
}

function zonedTime(
  day: { year: number; month: number; day: number },
  hour: number,
  minute: number,
  timeZone: string
) {
  const wall = Date.UTC(day.year, day.month - 1, day.day, hour, minute);
  const seen = zonedParts(wall, timeZone);
  const offset =
    Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) -
    wall;
  return wall - offset;
}
