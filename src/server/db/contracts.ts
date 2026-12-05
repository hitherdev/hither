import { epochMs, sqlDate } from "./wire";

export function toDeviceWire<T extends { last_seen_at: Date | number | null }>(
  row: T
) {
  return { ...row, last_seen_at: sqlDate(row.last_seen_at) };
}

export function toConnectionWire<T extends { expiresAt: Date | null }>(row: T) {
  return { ...row, expiresAt: epochMs(row.expiresAt) };
}

export function toPairingWire<T extends { accessExpiresAt: Date | null }>(
  row: T
) {
  return { ...row, accessExpiresAt: epochMs(row.accessExpiresAt) };
}

export function toExtensionWire<
  T extends { expiresAt: Date; requestedAt: Date | null },
>(row: T) {
  return {
    ...row,
    expiresAt: epochMs(row.expiresAt),
    requestedAt: epochMs(row.requestedAt),
  };
}

export function toCredentialWire<T extends { expiresAt: Date | number }>(
  row: T
) {
  return { ...row, expiresAt: epochMs(row.expiresAt) };
}

export function toJobWire<
  T extends {
    submittedAt: Date;
    updatedAt: Date;
    expiresAt: Date;
  },
>(row: T) {
  return {
    ...row,
    submittedAt: epochMs(row.submittedAt),
    updatedAt: epochMs(row.updatedAt),
    expiresAt: epochMs(row.expiresAt),
  };
}

export function toTransferWire<T extends { expiresAt: Date }>(row: T) {
  return { ...row, expiresAt: epochMs(row.expiresAt) };
}

export function toPolicyWire<
  T extends { expiresAt?: Date | number | null; checkedAt?: Date | number },
>(policy: T) {
  return {
    ...policy,
    ...(policy.expiresAt === undefined
      ? {}
      : { expiresAt: epochMs(policy.expiresAt) }),
    ...(policy.checkedAt === undefined
      ? {}
      : { checkedAt: epochMs(policy.checkedAt) }),
  };
}

export function toConsoleAgent<
  T extends { last_seen_at: Date | null; revoked_at: Date | null },
>(row: T) {
  return {
    ...row,
    last_seen_at: epochMs(row.last_seen_at),
    revoked_at: epochMs(row.revoked_at),
  };
}

export function toConsoleGrant<
  T extends {
    expires_at: Date | null;
    revoked_at: Date | string | null;
  },
>(row: T) {
  const revoked = row.revoked_at;
  return {
    ...row,
    expires_at: epochMs(row.expires_at),
    revoked_at: revoked instanceof Date ? String(revoked.getTime()) : revoked,
  };
}

export function toConsoleEnrollment<
  T extends { expires_at: Date; used_at?: Date | null },
>(row: T) {
  return {
    ...row,
    expires_at: epochMs(row.expires_at),
    ...(row.used_at === undefined ? {} : { used_at: epochMs(row.used_at) }),
  };
}

export function toConsoleDevice<
  T extends {
    last_seen_at: Date | null;
  },
>(row: T) {
  return toDeviceWire(row);
}

export function toQueuedJobWire<T extends { expiresAt: Date }>(row: T) {
  return {
    ...row,
    expiresAt: row.expiresAt.getTime(),
    waitUntil: row.expiresAt.toISOString(),
  };
}
