import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { cookieSameSite, cookieScope } from "./cookie";
import type { BrowserCookie, CookieRead } from "./cookie";
import { decryptCookie } from "./keys";
import type { CookieKeys } from "./keys";

export async function readCookieDatabase<T>(
  path: string,
  read: (db: DatabaseSync) => T
): Promise<T> {
  const { DatabaseSync } = await import("node:sqlite");
  const directory = await mkdtemp(join(tmpdir(), "hither-cookie-"));
  const snapshot = join(directory, "cookies.sqlite");
  let result: T;
  try {
    await snapshotDatabase(path, snapshot);
    const db = new DatabaseSync(snapshot);
    try {
      result = read(db);
    } finally {
      db.close();
    }
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "browser_cookie_cleanup_failed",
        { cause: cleanupError }
      );
    }
    throw error;
  }
  await rm(directory, { recursive: true, force: true });
  return result;
}

function databaseLocked(error: unknown): boolean {
  const code = (error as { errcode?: number }).errcode;
  return code !== undefined && [5, 6].includes(code & 255);
}

async function snapshotDatabase(path: string, snapshot: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  try {
    const source = new DatabaseSync(path, { readOnly: true, timeout: 100 });
    try {
      source.prepare("VACUUM INTO ?").run(snapshot);
      return;
    } finally {
      source.close();
    }
  } catch (error) {
    if (
      !databaseLocked(error) &&
      !["EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
    ) {
      throw error;
    }
  }
  await copyLockedDatabase(path, snapshot);
}

async function copyLockedDatabase(
  path: string,
  snapshot: string
): Promise<void> {
  try {
    await copyFile(path, snapshot);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      try {
        await copyFile(`${path}${suffix}`, `${snapshot}${suffix}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    }
  } catch (error) {
    if (
      ["EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
    ) {
      throw new Error(
        "source_browser_running: close the source browser and retry the copy",
        { cause: error }
      );
    }
    throw error;
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions -- SQLite rows cast from a Record, which needs the implicit index signature only type aliases have.
type FirefoxRow = {
  host: string;
  name: string;
  value: string;
  path: string;
  expiry: bigint;
  isSecure: bigint;
  isHttpOnly: bigint;
  sameSite: bigint | null;
  rawSameSite: bigint | null;
  originAttributes: string;
};

function firefoxCookie(row: FirefoxRow, version: number): BrowserCookie {
  const secure = row.isSecure === 1n;
  const unspecified = row.sameSite === 1n && row.rawSameSite === 0n;
  return {
    ...cookieScope(row.host, row.path, secure),
    name: row.name,
    value: row.value,
    path: row.path,
    secure,
    httpOnly: row.isHttpOnly === 1n,
    ...(row.expiry > 0n
      ? {
          expires:
            version >= 16 ? Number(row.expiry / 1000n) : Number(row.expiry),
        }
      : {}),
    sameSite: unspecified
      ? undefined
      : cookieSameSite(row.sameSite === null ? null : Number(row.sameSite)),
  };
}

function firefoxRows(db: DatabaseSync): FirefoxRow[] {
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(moz_cookies)")
      .all()
      .map((row) => String(row.name))
  );
  const raw = columns.has("rawSameSite")
    ? "rawSameSite"
    : "null as rawSameSite";
  const sameSite = columns.has("sameSite") ? "sameSite" : "null as sameSite";
  const attributes = columns.has("originAttributes")
    ? "originAttributes"
    : "'' as originAttributes";
  const order = columns.has("lastAccessed") ? "lastAccessed desc," : "";
  const statement = db.prepare(
    `select host,name,value,path,expiry,isSecure,isHttpOnly,${sameSite},${raw},${attributes} from moz_cookies order by ${order} rowid asc`
  );
  statement.setReadBigInts(true);
  return statement.all() as FirefoxRow[];
}

function firefoxPartition(
  value: string,
  host: string
): BrowserCookie["partitionKey"] {
  const match = /^\((https?),([^,()]+)(?:,([0-9]+))?(?:,(f))?\)$/.exec(value);
  if (!match) {
    throw new Error("invalid_partition");
  }
  const site = match[2]!;
  const bare = host.replace(/^\./, "");
  return {
    topLevelSite: `${match[1]}://${site}`,
    hasCrossSiteAncestor:
      match[4] === "f" || !(bare === site || bare.endsWith(`.${site}`)),
  };
}

function firefoxOrigin(row: FirefoxRow): BrowserCookie["partitionKey"] {
  const origin = new URLSearchParams(row.originAttributes.replace(/^\^/, ""));
  for (const [key, value] of origin) {
    if (key === "privateBrowsingId" && value === "0") {
      continue;
    }
    if (key !== "userContextId" && key !== "partitionKey") {
      throw new Error("unsupported_origin_attributes");
    }
  }
  const partition = origin.get("partitionKey");
  return partition ? firefoxPartition(partition, row.host) : undefined;
}

export function readFirefoxDatabase(db: DatabaseSync): CookieRead {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  const cookies: BrowserCookie[] = [];
  const skippedReasons: Record<string, number> = {};
  const seen = new Set<string>();
  let skipped = 0;
  for (const row of firefoxRows(db)) {
    try {
      const partitionKey = firefoxOrigin(row);
      const key = JSON.stringify([row.host, row.name, row.path, partitionKey]);
      if (seen.has(key)) {
        throw new Error("duplicate_container");
      }
      seen.add(key);
      cookies.push({
        ...firefoxCookie(row, version),
        ...(partitionKey ? { partitionKey } : {}),
      });
    } catch (error) {
      const reason = (error as Error).message;
      if (
        ![
          "invalid_partition",
          "unsupported_origin_attributes",
          "duplicate_container",
        ].includes(reason)
      ) {
        throw error;
      }
      skipped++;
      skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
    }
  }
  return { cookies, skipped, skippedReasons };
}

// oxlint-disable-next-line typescript/consistent-type-definitions -- SQLite rows cast from a Record, which needs the implicit index signature only type aliases have.
type ChromiumRow = {
  host_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array;
  path: string;
  expires_utc: bigint;
  is_secure: bigint;
  is_httponly: bigint;
  samesite: bigint;
  partition: string;
  has_cross_site_ancestor: bigint;
};

function chromiumRows(db: DatabaseSync): ChromiumRow[] {
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(cookies)")
      .all()
      .map((row) => String(row.name))
  );
  const partition = columns.has("top_frame_site_key")
    ? "top_frame_site_key"
    : "''";
  const ancestor = columns.has("has_cross_site_ancestor")
    ? "has_cross_site_ancestor"
    : "1";
  const statement = db.prepare(
    `select host_key,name,value,encrypted_value,path,expires_utc,is_secure,is_httponly,samesite,${partition} as partition,${ancestor} as has_cross_site_ancestor from cookies`
  );
  statement.setReadBigInts(true);
  return statement.all() as ChromiumRow[];
}

export function readChromiumDatabase(
  db: DatabaseSync,
  keys: CookieKeys,
  os: NodeJS.Platform
): CookieRead {
  const version = Number(
    db.prepare("select value from meta where key='version'").get()?.value
  );
  if (!Number.isInteger(version)) {
    throw new TypeError("browser_cookie_schema_unknown");
  }
  const rows = chromiumRows(db);
  const cookies: BrowserCookie[] = [];
  let skipped = 0;
  for (const row of rows) {
    const value = row.encrypted_value.length
      ? decryptCookie(row.encrypted_value, keys, row.host_key, version, os)
      : row.value;
    if (value === null) {
      skipped++;
      continue;
    }
    const secure = row.is_secure === 1n;
    cookies.push({
      ...cookieScope(row.host_key, row.path, secure),
      name: row.name,
      value,
      path: row.path,
      secure,
      httpOnly: row.is_httponly === 1n,
      ...(row.expires_utc > 0n
        ? {
            expires:
              Number(row.expires_utc - 11_644_473_600_000_000n) / 1_000_000,
          }
        : {}),
      sameSite: cookieSameSite(Number(row.samesite)),
      ...(row.partition
        ? {
            partitionKey: {
              topLevelSite: row.partition,
              hasCrossSiteAncestor: row.has_cross_site_ancestor === 1n,
            },
          }
        : {}),
    });
  }
  return {
    cookies,
    skipped,
    skippedReasons: skipped ? { decryption_failed: skipped } : {},
  };
}
