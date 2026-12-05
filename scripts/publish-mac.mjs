import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [bucket, directory = "dist/mac"] = process.argv.slice(2);
if (!bucket || !/^[a-z0-9-]+$/.test(bucket)) {
  throw new Error("Usage: publish-mac.mjs BUCKET [DIRECTORY]");
}
const architectures = {};
let release;
for (const arch of ["arm64", "x64"]) {
  const archive = JSON.parse(
    await readFile(join(directory, arch, "archive.json"), "utf-8")
  );
  if (
    release &&
    (release.version !== archive.version || release.origin !== archive.origin)
  ) {
    throw new Error("release_metadata_mismatch");
  }
  release = archive;
  const filename = `Hither-mac-${arch}.zip`;
  const path = join(directory, arch, filename);
  const bytes = await readFile(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (
    bytes.length !== archive.size ||
    sha256 !== archive.sha256 ||
    archive.architecture !== arch
  ) {
    throw new Error("release_checksum_mismatch");
  }
  const key = `${bucket}/mac/${archive.version}/${filename}`;
  // Refuse to replace any existing immutable release. Wrangler get fails both
  // on missing objects and transport errors; only an explicit 404 is absence.
  try {
    execFileSync(
      "npx",
      [
        "wrangler",
        "r2",
        "object",
        "get",
        key,
        "--remote",
        "--file",
        join(directory, `existing-${arch}.zip`),
      ],
      { stdio: "pipe" }
    );
    throw new Error("release_already_exists");
  } catch (error) {
    if (
      !String(error.stderr).includes("404") &&
      !String(error.stderr).includes("does not exist")
    ) {
      throw error;
    }
  }
  execFileSync(
    "npx",
    [
      "wrangler",
      "r2",
      "object",
      "put",
      key,
      "--remote",
      "--file",
      path,
      "--content-type",
      "application/zip",
    ],
    { stdio: "inherit" }
  );
  architectures[arch] = { size: archive.size, sha256 };
}
const manifest = join(directory, "latest.json");
await writeFile(
  manifest,
  JSON.stringify({
    version: release.version,
    origin: release.origin,
    architectures,
  })
);
// Publication is last, after both immutable archives exist.
execFileSync(
  "npx",
  [
    "wrangler",
    "r2",
    "object",
    "put",
    `${bucket}/mac/latest.json`,
    "--remote",
    "--file",
    manifest,
    "--content-type",
    "application/json",
    "--cache-control",
    "no-store",
  ],
  { stdio: "inherit" }
);
