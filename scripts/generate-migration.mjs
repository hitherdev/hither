import { execFileSync } from "node:child_process";
import { copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const history = "drizzle-migrations";
const before = new Set(await readdir(history));
execFileSync(
  process.execPath,
  ["node_modules/drizzle-kit/bin.js", "generate", ...process.argv.slice(2)],
  { stdio: "inherit" }
);
const added = (await readdir(history, { withFileTypes: true })).filter(
  (entry) => entry.isDirectory() && !before.has(entry.name)
);
if (added.length > 1) {
  throw new Error("Expected at most one generated migration");
}
if (added.length === 1) {
  const files = await readdir("migrations");
  const numbers = files.flatMap(
    (file) => /^([0-9]{4})_.*\.sql$/.exec(file)?.[1] ?? []
  );
  const next = Math.max(...numbers.map(Number)) + 1;
  if (next > 9999) {
    throw new Error("Migration number exceeds four digits");
  }
  const name = added[0].name.replace(/^\d{14}_/, "");
  const destination = join(
    "migrations",
    `${String(next).padStart(4, "0")}_${name}.sql`
  );
  await copyFile(join(history, added[0].name, "migration.sql"), destination, 1);
  console.log(`Wrangler migration: ${destination}`);
}
