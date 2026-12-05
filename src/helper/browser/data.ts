import { execFile } from "node:child_process";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { openCookieBrowser } from "./cdp";
import { readCookieDatabase } from "./cookie-database";
import type { BrowserSource, SourceProfile } from "./sources";

export interface BrowserData {
  history: { url: string; title: string; time: number | bigint }[];
  bookmarks: { url: string; title: string }[];
}

function historyRows(db: DatabaseSync, sql: string) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all().map((row) => {
    if (typeof row.time !== "bigint") {
      throw new TypeError("browser_history_time_invalid");
    }
    return { url: String(row.url), title: String(row.title), time: row.time };
  });
}

export function readFirefoxData(db: DatabaseSync): BrowserData {
  return {
    history: historyRows(
      db,
      "select url, coalesce(title,'') as title, last_visit_date as time from moz_places where last_visit_date is not null order by last_visit_date desc limit 50000"
    ).map((row) => ({
      url: row.url,
      title: row.title,
      time: row.time + 11_644_473_600_000_000n,
    })),
    bookmarks: db
      .prepare(
        "select p.url, coalesce(b.title,p.title,'') as title from moz_bookmarks b join moz_places p on p.id=b.fk where b.type=1 limit 50000"
      )
      .all()
      .map((row) => ({ url: String(row.url), title: String(row.title) })),
  };
}

export function chromiumBookmarks(value: unknown): BrowserData["bookmarks"] {
  const result: BrowserData["bookmarks"] = [];
  const queue: unknown[] = [value];
  while (queue.length && result.length < 50_000) {
    const item = queue.shift();
    if (!item || typeof item !== "object") {
      continue;
    }
    const node = item as {
      type?: string;
      url?: string;
      name?: string;
      children?: unknown[];
      roots?: Record<string, unknown>;
    };
    if (node.type === "url" && typeof node.url === "string") {
      result.push({ url: node.url, title: node.name ?? "" });
    }
    if (Array.isArray(node.children)) {
      queue.push(...node.children.slice(0, 50_000 - queue.length));
    }
    if (node.roots) {
      queue.push(...Object.values(node.roots));
    }
  }
  return result;
}

async function optionalStore<T>(read: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (
      code === "ENOENT" ||
      (error as Error).message.startsWith("source_browser_running:") ||
      [5, 6].includes(((error as { errcode?: number }).errcode ?? 0) & 255)
    ) {
      return empty;
    }
    throw error;
  }
}

export async function readBrowserData(
  source: BrowserSource,
  profile: SourceProfile,
  home: string
): Promise<BrowserData> {
  if (source.engine === "safari") {
    return await readSafariData(home);
  }
  if (source.engine === "firefox") {
    return await optionalStore(
      async () =>
        await readDataDatabase(
          join(profile.directory, "places.sqlite"),
          readFirefoxData
        ),
      { history: [], bookmarks: [] }
    );
  }
  const history = await optionalStore(
    async () =>
      await readDataDatabase(join(profile.directory, "History"), (db) =>
        historyRows(
          db,
          "select url, coalesce(title,'') as title, last_visit_time as time from urls where last_visit_time is not null order by last_visit_time desc limit 50000"
        )
      ),
    []
  );
  const bookmarks = await optionalStore(
    async () =>
      chromiumBookmarks(
        JSON.parse(
          await readFile(join(profile.directory, "Bookmarks"), "utf-8")
        )
      ),
    []
  );
  return { history, bookmarks };
}

export async function saveBrowserData(
  directory: string,
  data: BrowserData,
  executable: string
): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const target = join(directory, "Default");
  await mkdir(target, { recursive: true, mode: 0o700 });
  if (data.history.length) {
    const historyPath = join(target, "History");
    await initializeHistory(directory, historyPath, executable);
    const db = new DatabaseSync(historyPath);
    try {
      db.exec("BEGIN");
      const insert = db.prepare(
        "insert or ignore into urls(url,title,visit_count,typed_count,last_visit_time,hidden) values(?,?,1,0,?,0)"
      );
      const visit = db.prepare(
        "insert into visits(url,visit_time,from_visit,transition,segment_id,visit_duration) values(?,?,0,0,0,0)"
      );
      const urlId = db.prepare("select id from urls where url=?");
      for (const row of data.history) {
        insert.run(row.url, row.title, row.time);
        const found = urlId.get(row.url) as { id: number } | undefined;
        if (found) {
          visit.run(found.id, row.time);
        }
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
  if (data.bookmarks.length) {
    await writeFile(
      join(target, "Bookmarks"),
      JSON.stringify({
        version: 1,
        roots: {
          bookmark_bar: {
            type: "folder",
            id: "1",
            name: "Bookmarks bar",
            children: data.bookmarks.map((row, index) => ({
              type: "url",
              id: String(index + 4),
              name: row.title,
              url: row.url,
            })),
          },
          other: {
            type: "folder",
            id: "2",
            name: "Other bookmarks",
            children: [],
          },
          synced: {
            type: "folder",
            id: "3",
            name: "Mobile bookmarks",
            children: [],
          },
        },
      }),
      { mode: 0o600 }
    );
  }
}

export function safariBookmarks(value: unknown): BrowserData["bookmarks"] {
  const result: BrowserData["bookmarks"] = [];
  const queue: unknown[] = [value];
  while (queue.length && result.length < 50_000) {
    const item = queue.shift();
    if (!item || typeof item !== "object") {
      continue;
    }
    const node = item as {
      URLString?: string;
      URIDictionary?: { title?: string };
      Children?: unknown[];
    };
    if (typeof node.URLString === "string") {
      result.push({
        url: node.URLString,
        title: node.URIDictionary?.title ?? "",
      });
    }
    if (Array.isArray(node.Children)) {
      queue.push(...node.Children.slice(0, 50_000 - queue.length));
    }
  }
  return result;
}

async function readSafariData(home: string): Promise<BrowserData> {
  const directory = join(home, "Library/Safari");
  const history = await optionalStore(
    async () =>
      await readDataDatabase(join(directory, "History.db"), (db) =>
        db
          .prepare(
            "select i.url, coalesce(v.title,'') as title, max(v.visit_time) as time from history_items i join history_visits v on v.history_item=i.id group by i.id order by time desc limit 50000"
          )
          .all()
          .map((row) => ({
            url: String(row.url),
            title: String(row.title),
            time: Math.round((Number(row.time) + 12_622_780_800) * 1_000_000),
          }))
      ),
    []
  );
  const bookmarks = await optionalStore(async () => {
    await readFile(join(directory, "Bookmarks.plist"));
    const { stdout } = await promisify(execFile)(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", join(directory, "Bookmarks.plist")],
      { maxBuffer: 32 * 1024 * 1024 }
    );
    return safariBookmarks(JSON.parse(stdout));
  }, []);
  return { history, bookmarks };
}

async function readDataDatabase<T>(
  path: string,
  read: (db: DatabaseSync) => T
): Promise<T> {
  await stat(path);
  return await readCookieDatabase(path, read);
}

async function initializeHistory(
  directory: string,
  path: string,
  executable: string
): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  let initialized: boolean;
  try {
    initialized =
      Number(
        db
          .prepare(
            "select count(*) as count from sqlite_master where type='table' and name in ('urls','visits')"
          )
          .get()!.count
      ) === 2;
  } finally {
    db.close();
  }
  if (initialized) {
    return;
  }
  // A committed navigation creates Chromium's complete version-specific schema.
  const { createServer } = await import("node:http");
  const server = createServer((_request, response) =>
    response.end("<!doctype html><title>hither history setup</title>")
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("browser_history_setup_failed");
  }
  try {
    const browser = await openCookieBrowser(executable, directory);
    try {
      const { targetId } = (await browser.request("Target.createTarget", {
        url: `http://127.0.0.1:${address.port}/`,
      })) as { targetId: string };
      const deadline = Date.now() + 10_000;
      while (true) {
        const { targetInfo } = (await browser.request("Target.getTargetInfo", {
          targetId,
        })) as { targetInfo: { title: string } };
        if (targetInfo.title === "hither history setup") {
          break;
        }
        if (Date.now() >= deadline) {
          throw new Error("browser_history_initialization_timeout");
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await browser.close();
    }
    const initializedDb = new DatabaseSync(path);
    try {
      initializedDb.exec("BEGIN");
      initializedDb
        .prepare(
          "delete from visits where url in (select id from urls where url like ?)"
        )
        .run(`http://127.0.0.1:${address.port}/%`);
      initializedDb
        .prepare("delete from urls where url like ?")
        .run(`http://127.0.0.1:${address.port}/%`);
      initializedDb.exec("COMMIT");
    } finally {
      initializedDb.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      })
    );
  }
}
