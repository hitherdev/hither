import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

import { confirmAgentClaim } from "../../src/server/agents/claim.ts";
import {
  consoleRoute,
  consoleSnapshot,
} from "../../src/server/console/console.ts";
import { database } from "../../src/server/db/client.ts";
import { oauthRoute } from "../../src/server/oauth/oauth.ts";
import worker, {
  AgentEvents as AgentEventsDO,
  DeviceConnection as Broker,
} from "../../src/server/worker.ts";
import { helperProtocolVersion } from "../../src/shared/protocol.ts";

const cachedResponses = new Map();
globalThis.caches ??= {
  default: {
    match: async (url) => cachedResponses.get(url)?.clone(),
    put: async (url, response) => {
      cachedResponses.set(url, response.clone());
    },
  },
};

// The Workers stream class transfer parts go through, which Node lacks.
globalThis.FixedLengthStream ??= class FixedLengthStream extends (
  TransformStream
) {
  constructor(length) {
    let seen = 0;
    super({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > length) {
          throw new TypeError("FixedLengthStream: too many bytes");
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (seen !== length) {
          throw new TypeError("FixedLengthStream: too few bytes");
        }
      },
    });
  }
};
let migrationsPromise;
function loadMigrations() {
  migrationsPromise ??= (async () => {
    const files = (await readdir("migrations"))
      .filter((file) => file.endsWith(".sql"))
      .toSorted();
    return await Promise.all(
      files.map(async (file) => await readFile(`migrations/${file}`, "utf-8"))
    );
  })();
  return migrationsPromise;
}

/** An in-memory R2 bucket with the calls job results use. */
export function memoryBucket() {
  const objects = new Map();
  const object = (key) =>
    objects.has(key)
      ? {
          key,
          size: Buffer.byteLength(objects.get(key)),
          text: async () => objects.get(key),
        }
      : null;
  return {
    objects,
    put: async (key, value) => {
      objects.set(key, String(value));
    },
    get: async (key) => object(key),
    head: async (key) => object(key),
    delete: async (keys) => {
      for (const key of [keys].flat()) {
        objects.delete(key);
      }
    },
    list: async ({ prefix = "" } = {}) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => object(key)),
      truncated: false,
    }),
  };
}

function rateLimiter(limit) {
  const counts = new Map();
  return {
    async limit({ key, delta = 1 }) {
      const count = counts.get(key) ?? 0;
      if (count >= limit) {
        return { success: false };
      }
      counts.set(key, count + delta);
      return { success: true };
    },
  };
}

// D1 and Durable Object SQLite both refuse a query with more than 100 bound
// parameters; local SQLite allows far more, so the fixture enforces it.
const maxBoundParameters = 100;
function checkBinds(binds) {
  if (binds.length > maxBoundParameters) {
    throw new Error(`too many SQL variables: ${binds.length}`);
  }
}

function attachSqliteStorage(ctx, onAlarm, manualAlarms = false) {
  const sqlite = new DatabaseSync(":memory:");
  ctx.storage ??= {};
  ctx.storage.sql ??= {
    exec(sql, ...binds) {
      checkBinds(binds);
      const statement = sqlite.prepare(sql);
      if (statement.columns().length) {
        const rows = statement.all(...binds);
        return {
          toArray: () => rows,
          rowsWritten: 0,
          raw: () => ({
            toArray: () => rows.map((row) => Object.values(row)),
            next: () => ({
              value: rows[0] && Object.values(rows[0]),
              done: rows.length === 0,
            }),
          }),
          next: () => ({ value: rows[0], done: rows.length === 0 }),
        };
      }
      const result = statement.run(...binds);
      return { toArray: () => [], rowsWritten: result.changes };
    },
  };
  ctx.storage.transactionSync ??= (transaction) => {
    sqlite.exec("BEGIN");
    try {
      const result = transaction();
      sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  };
  ctx.waitUntil ??= (promise) => {
    globalThis.__analyticsTasks?.push(promise);
    void promise.catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  ctx.blockConcurrencyWhile ??= async (callback) => await callback();
  let timer;
  let alarmAt = null;
  let alarmRunning = null;
  const runAlarm = async () => {
    clearTimeout(timer);
    alarmAt = null;
    if (alarmRunning) {
      await alarmRunning;
      return;
    }
    alarmRunning = Promise.resolve()
      .then(async () => await onAlarm())
      .finally(() => {
        alarmRunning = null;
      });
    await alarmRunning;
  };
  ctx.storage.getAlarm ??= async () => alarmAt;
  ctx.storage.deleteAlarm ??= async () => {
    clearTimeout(timer);
    alarmAt = null;
  };
  ctx.storage.setAlarm ??= async (time) => {
    clearTimeout(timer);
    alarmAt = time;
    if (manualAlarms) {
      return;
    }
    timer = setTimeout(
      () => {
        alarmAt = null;
        runAlarm().catch((error) => {
          console.error(error);
          process.exitCode = 1;
        });
      },
      Math.max(0, time - Date.now())
    );
    timer.unref();
  };
  return { sqlite, runAlarm };
}

export async function workerFixture({ manualEventAlarms = false } = {}) {
  class DeviceConnection extends Broker {
    constructor(ctx, env) {
      const { runAlarm } = attachSqliteStorage(
        ctx,
        async () => await Broker.prototype.alarm.call(this)
      );
      super(ctx, env);
      this.alarm = runAlarm;
    }
  }
  class AgentEvents extends AgentEventsDO {
    constructor(ctx, env) {
      const { sqlite, runAlarm } = attachSqliteStorage(
        ctx,
        async () => await AgentEventsDO.prototype.alarm.call(this),
        manualEventAlarms
      );
      super(ctx, env);
      this.__sqlite = sqlite;
      this.alarm = runAlarm;
    }
  }
  const db = new DatabaseSync(":memory:");
  for (const sql of await loadMigrations()) {
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  let nextBookmark = 0;
  const agentEventInstances = new Map();
  const env = {
    AUTH_RATE_LIMIT: rateLimiter(20),
    OAUTH_RATE_LIMIT: rateLimiter(20),
    EVENTS_RATE_LIMIT: rateLimiter(60),
    WEBHOOK_VERIFY_RATE_LIMIT: rateLimiter(10),
    BETTER_AUTH_URL: "https://fixture.test",
    BETTER_AUTH_SECRET: "synthetic-oauth-secret-long-enough-for-testing",
    AGENT_EVENTS: {
      getByName(id) {
        if (!agentEventInstances.has(id)) {
          agentEventInstances.set(id, new AgentEvents({}, env));
        }
        return agentEventInstances.get(id);
      },
    },
    DB: {
      withSession() {
        const current = `fixture-bookmark-${++nextBookmark}`;
        let bookmark = null;
        return {
          prepare: (sql) => {
            bookmark = current;
            return this.prepare(sql);
          },
          batch: async (statements) => {
            bookmark = current;
            return await this.batch(statements);
          },
          getBookmark: () => bookmark,
        };
      },
      prepare(sql) {
        return {
          bind(...values) {
            checkBinds(values);
            const statement = db.prepare(sql);
            return {
              first: async () => statement.get(...values) ?? null,
              all: async () => ({ results: statement.all(...values) }),
              raw: async () => {
                // D1 raw rows preserve both columns when joined tables share a name.
                statement.setReturnArrays(true);
                return statement.all(...values);
              },
              // Like D1, run() returns rows for queries, which batch() relies on.
              run: async () => {
                if (statement.columns().length > 0) {
                  const results = statement.all(...values);
                  return { results, meta: { changes: results.length } };
                }
                return {
                  results: [],
                  meta: { changes: statement.run(...values).changes },
                };
              },
            };
          },
        };
      },
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = await Promise.all(
            statements.map((statement) => statement.run())
          );
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    BULK: memoryBucket(),
  };
  let devices;
  Object.defineProperty(env, "DEVICES", {
    get: () => devices,
    set(namespace) {
      const brokers = new Map();
      devices = {
        getByName(id) {
          const mock = namespace.getByName(id);
          if (mock instanceof Broker) {
            return mock;
          }
          if (!brokers.has(id)) {
            brokers.set(
              id,
              new DeviceConnection({ getWebSockets: () => [] }, env)
            );
          }
          const broker = brokers.get(id);
          const proxy = new Proxy(mock, {
            get(target, key) {
              if (key === "readiness" && !(key in target)) {
                return async () => {
                  if (!(await proxy.connected())) {
                    return "offline";
                  }
                  const row = db
                    .prepare("SELECT protocol FROM devices WHERE id=?")
                    .get(id);
                  return row?.protocol >= helperProtocolVersion
                    ? "ready"
                    : "update_required";
                };
              }
              if (key in target) {
                return target[key];
              }
              const value = broker[key];
              return typeof value === "function" ? value.bind(proxy) : value;
            },
          });
          return proxy;
        },
      };
    },
  });
  const fetch = async (input, init) =>
    worker.fetch(
      input instanceof Request ? input : new Request(input, init),
      env
    );
  return {
    db,
    env,
    oauthRoute,
    consoleRoute,
    consoleSnapshot,
    confirmAgentClaim,
    database,
    helperProtocolVersion,
    fetch,
    DeviceConnection,
    AgentEvents,
    scheduled: () => worker.scheduled({}, env),
  };
}
