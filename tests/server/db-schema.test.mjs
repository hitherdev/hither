import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { test } from "vite-plus/test";

test("db schema", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-drizzle-schema-"));
  const node = process.execPath;
  const kit = resolve("node_modules/drizzle-kit/bin.js");
  const wrangler = resolve("node_modules/wrangler/bin/wrangler.js");
  const expected = new DatabaseSync(":memory:");
  let actual;
  function normalizeSQL(value) {
    return value
      .split(/('(?:''|[^'])*')/)
      .map((part, i) =>
        i % 2 === 1 ? part : part.replaceAll(/[\s`"]/g, "").toLowerCase()
      )
      .join("");
  }

  function indexInfo(db, table, entry) {
    const columns = db
      .prepare(`PRAGMA index_info('${entry.name}')`)
      .all()
      .map((c) => c.name);
    let name = entry.origin;
    if (entry.origin === "c") {
      name = entry.name;
    }
    // Drizzle's SQL exporter names an inline UNIQUE as a unique index. Compare
    // those implicit names by constraint, while retaining every explicit name.
    if (entry.unique && entry.name === `${table}_${columns.join("_")}_unique`) {
      name = "u";
    }
    const ddl = db
      .prepare("SELECT sql FROM sqlite_master WHERE name=?")
      .get(entry.name)?.sql;
    return {
      name,
      unique: entry.unique,
      columns,
      where: entry.partial ? normalizeSQL(ddl.split(/\bwhere\b/i)[1]) : null,
    };
  }

  function indexes(db, table) {
    return db
      .prepare(`PRAGMA index_list('${table}')`)
      .all()
      .map((entry) => indexInfo(db, table, entry))
      .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  function constraints(db, table) {
    const ddl = db
      .prepare("SELECT sql FROM sqlite_master WHERE name=?")
      .get(table).sql;
    const checks = [];
    for (const match of ddl.matchAll(/\bCHECK\s*\(/gi)) {
      let depth = 1;
      let end = match.index + match[0].length;
      const start = end;
      while (depth) {
        if (ddl[end] === "(") {
          depth++;
        }
        if (ddl[end] === ")") {
          depth--;
        }
        end++;
      }
      checks.push(normalizeSQL(ddl.slice(start, end - 1)));
    }
    return checks.toSorted((a, b) => a.localeCompare(b));
  }
  const migrationDir = join(directory, "migrations");
  const config = join(directory, "wrangler.json");
  function applyMigrations() {
    execFileSync(
      node,
      [
        wrangler,
        "d1",
        "migrations",
        "apply",
        "DB",
        "--config",
        config,
        "--local",
        "--persist-to",
        directory,
      ],
      { stdio: "pipe", env: { ...process.env, CI: "true" } }
    );
  }

  try {
    await cp("migrations", migrationDir, { recursive: true });
    await writeFile(
      config,
      JSON.stringify({
        name: "hither-schema-test",
        d1_databases: [
          {
            binding: "DB",
            database_name: "hither-local",
            database_id: "00000000-0000-0000-0000-000000000000",
            migrations_dir: "migrations",
          },
        ],
      })
    );
    applyMigrations();
    const files = await readdir(directory, { recursive: true });
    const sqlite = files.find(
      (file) => file.endsWith(".sqlite") && file.includes("d1")
    );
    assert.ok(
      sqlite,
      "fresh local D1 produces a SQLite database for schema verification"
    );
    actual = new DatabaseSync(join(directory, sqlite));
    actual.exec(
      "INSERT INTO devices(id,name,token_hash,protocol) VALUES('test','machine','fixture',1)"
    );
    assert.equal(
      actual
        .prepare("SELECT notify_agents FROM devices WHERE id = 'test'")
        .get().notify_agents,
      1
    );
    const ddl = execFileSync(
      node,
      [kit, "export", "--config", "drizzle.config.ts"],
      { encoding: "utf-8" }
    );
    expected.exec(ddl);
    const names = (db) =>
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV','_cf_METADATA','d1_migrations') ORDER BY name"
        )
        .all()
        .map((r) => r.name);
    assert.deepEqual(
      names(actual),
      names(expected),
      "Drizzle defines every migrated D1 table and no extra tables"
    );
    assert.equal(
      names(actual).includes("offline_jobs"),
      false,
      "Migration 0037 drops the populated D1 job table; jobs live in each computer's broker"
    );
    for (const table of names(actual)) {
      const columns = (db) =>
        db
          .prepare(`PRAGMA table_info('${table}')`)
          .all()
          .map(({ cid: _cid, ...column }) => column)
          .toSorted((a, b) => a.name.localeCompare(b.name));
      assert.deepEqual(
        columns(expected),
        columns(actual),
        `${table}: columns, defaults, nullability and primary keys match migrations`
      );
      const fks = (db) =>
        db
          .prepare(`PRAGMA foreign_key_list('${table}')`)
          .all()
          .map(({ id: _id, ...fk }) => fk)
          .toSorted((a, b) =>
            JSON.stringify(a).localeCompare(JSON.stringify(b))
          );
      assert.deepEqual(
        fks(expected),
        fks(actual),
        `${table}: foreign keys and actions match migrations`
      );
      assert.deepEqual(
        indexes(expected, table),
        indexes(actual, table),
        `${table}: unique, ordinary and partial indexes match migrations`
      );
      assert.deepEqual(
        constraints(expected, table),
        constraints(actual, table),
        `${table}: CHECK constraints match migrations`
      );
    }
    const out = join(directory, "generated");
    await cp("drizzle-migrations", out, { recursive: true });
    const before = await readdir(out);
    const generate = (schema) =>
      execFileSync(
        node,
        [
          kit,
          "generate",
          "--dialect",
          "sqlite",
          "--schema",
          schema,
          "--out",
          relative(process.cwd(), out),
          "--name",
          "future",
        ],
        { stdio: "pipe" }
      );
    generate(resolve("src/server/db/schema.ts"));
    assert.deepEqual(
      await readdir(out),
      before,
      "generating against the checked-in baseline produces no SQL migration"
    );
    const futureSchema = join(directory, "future.ts");
    await writeFile(
      futureSchema,
      `export * from ${JSON.stringify(resolve("src/server/db/schema.ts"))};
import {sqliteTable,text} from ${JSON.stringify(resolve("node_modules/drizzle-orm/sqlite-core/index.js"))};
export const future = sqliteTable("schema_generation_probe",{value:text("value")});
`
    );
    generate(futureSchema);
    const added = (await readdir(out)).filter((name) => !before.includes(name));
    assert.equal(
      added.length,
      1,
      "schema change generates one migration folder"
    );
    const future = await readFile(
      join(out, added[0], "migration.sql"),
      "utf-8"
    );
    expected.exec(future);
    assert.equal(
      names(expected).length,
      names(actual).length + 1,
      "future migration adds only the new schema table without recreating the baseline"
    );
    console.log(
      "PASS: fresh local D1 matches Drizzle tables, columns, defaults, indexes, FKs and checks; current schema generates no migration"
    );
  } finally {
    actual?.close();
    expected.close();
    await rm(directory, { recursive: true, force: true });
  }
});
