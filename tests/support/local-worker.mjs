import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Log, LogLevel, Miniflare } from "miniflare";

// Matches the local database in cloudflare.config.ts. The CLI accepts only
// well-formed UUIDs.
const databaseId = "00000000-0000-4000-8000-000000000000";
const bulkBucket = "hither-local-bulk";

/** Runs a `cf` command on the resources stored in `state`, never on Cloudflare. */
function cf(state, args, options) {
  return execFileSync(
    process.execPath,
    ["node_modules/cf/bin/cf", ...args, "--local", "--persist-to", state],
    {
      stdio: "pipe",
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: "true", CF_SEND_TELEMETRY: "false" },
      ...options,
    }
  );
}

/** Applies the D1 migrations to the database in `state`. */
export function applyMigrations(state) {
  cf(state, ["d1", "migrations", "apply", databaseId, "--dir", "migrations"]);
}

/** Runs SQL on the database in `state` and returns the last statement's rows. */
export function localSql(state, command) {
  const output = cf(state, ["d1", "raw", databaseId, "--sql", command], {
    encoding: "utf-8",
  });
  const { columns, rows } = JSON.parse(output).at(-1).results;
  return rows.map((row) =>
    Object.fromEntries(columns.map((column, i) => [column, row[i]]))
  );
}

/** Whether the bulk bucket in `state` holds an object. */
export function bulkObjectExists(state, key) {
  const objects = JSON.parse(
    cf(
      state,
      ["r2", "objects", "list", "--bucket-name", bulkBucket, "--prefix", key],
      { encoding: "utf-8" }
    )
  );
  return objects.some((object) => object.key === key);
}

/**
 * Serves a bundled backend Worker on `port` with its storage in `state`, laid
 * out so the functions above reach the same database and bucket.
 */
export async function startLocalWorker({ script, assets, port, state, vars }) {
  const name = "hither-local";
  const rateLimit = (namespace, limit) => ({
    type: "rate-limit",
    namespace,
    simple: { limit, period: 60 },
  });
  const durableObject = (exportName) => ({
    type: "durable-object",
    worker: name,
    exportName,
  });
  const worker = new Miniflare({
    host: "127.0.0.1",
    port: Number(port),
    cf: false,
    log: new Log(LogLevel.WARN),
    resourcePersistencePath: join(state, "v3"),
    isolatedResourcePersistencePath: join(state, "isolated"),
    // Lets a `cf --local` process use the storage while the Worker runs.
    unsafeEnableSharedStorage: true,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name,
          compatibilityDate: "2026-11-01",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "worker.mjs",
            modules: {
              "worker.mjs": {
                type: "esm",
                contents: await readFile(script, "utf-8"),
              },
            },
          },
          assets: {
            directory: assets,
            hasUserWorker: true,
            runWorkerFirst: true,
          },
          exports: {
            DeviceConnection: { type: "durable-object", storage: "sqlite" },
            AgentEvents: { type: "durable-object", storage: "sqlite" },
          },
          env: {
            ASSETS: { type: "assets" },
            DEVICES: durableObject("DeviceConnection"),
            AGENT_EVENTS: durableObject("AgentEvents"),
            DB: { type: "d1", id: databaseId },
            BULK: { type: "r2", name: bulkBucket },
            ANALYTICS: {
              type: "analytics-engine-dataset",
              name: "hither_operations",
            },
            AUTH_RATE_LIMIT: rateLimit("37105", 20),
            OAUTH_RATE_LIMIT: rateLimit("37106", 20),
            EVENTS_RATE_LIMIT: rateLimit("37109", 60),
            WEBHOOK_VERIFY_RATE_LIMIT: rateLimit("37111", 10),
            ...Object.fromEntries(
              Object.entries(vars).map(([key, value]) => [
                key,
                { type: "text", value },
              ])
            ),
          },
        },
      },
    ],
  });
  await worker.ready;
  return worker;
}
