// Usage: node scripts/build-helper.mjs [--target T] [--version V] [--origin O]
//   [--ui PATH] [--archive] [--out DIR=dist/helper]
// Writes <out>/<target>/{hither, hither-ui, tools/, release.json}. Only builds
// given HITHER_RELEASE_PUBLIC_KEY (base64 raw Ed25519) update themselves.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { stageTools } from "./stage-tools.mjs";

const { values } = parseArgs({
  options: {
    target: { type: "string", default: `${process.platform}-${process.arch}` },
    version: { type: "string", default: "0.0.0" },
    origin: { type: "string", default: "http://127.0.0.1:8787" },
    ui: { type: "string" },
    archive: { type: "boolean", default: false },
    out: { type: "string", default: "dist/helper" },
  },
});
const { target, version, origin } = values;
if (!/^\d+\.\d+\.\d+$/.test(version) || new URL(origin).origin !== origin) {
  throw new Error("--version must be X.Y.Z and --origin a bare origin");
}
const [os, arch] = target.split("-");
const key = process.env.HITHER_RELEASE_PUBLIC_KEY ?? "";
if (key && Buffer.from(key, "base64").length !== 32) {
  throw new Error("HITHER_RELEASE_PUBLIC_KEY must be a base64 raw Ed25519 key");
}
const windows = os === "win32";
const output = resolve(values.out, target);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const helper = join(output, windows ? "hither.exe" : "hither");

execFileSync(
  "bun",
  [
    "build",
    "src/helper/main.ts",
    "--compile",
    `--target=bun-${windows ? "windows" : os}-${arch}`,
    // A release never reads configuration from the folder it starts in.
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--define",
    "HITHER_COMPILED=true",
    "--define",
    `HITHER_RELEASE_KEY=${JSON.stringify(key)}`,
    ...(windows ? ["--windows-title=Hither"] : []),
    "--outfile",
    helper,
  ],
  { stdio: "inherit" }
);
await stageTools(target, resolve("dist/tools", target));
await cp(resolve("dist/tools", target), join(output, "tools"), {
  recursive: true,
});
await rm(join(output, "tools/.staged"), { force: true });

// The native UI is optional per build host: a release without it runs headless.
const ui =
  values.ui ??
  (target === `${process.platform}-${process.arch}`
    ? resolve(
        "native/ui/target/release",
        windows ? "hither-ui.exe" : "hither-ui"
      )
    : undefined);
if (ui && existsSync(ui)) {
  const destination = join(output, windows ? "hither-ui.exe" : "hither-ui");
  await copyFile(ui, destination);
  await chmod(destination, 0o755);
} else {
  console.warn(`No native UI for ${target}; this release runs headless.`);
}
await writeFile(
  join(output, "release.json"),
  JSON.stringify({ version, origin, target })
);

if (values.archive && os !== "darwin") {
  const archive = resolve(values.out, `hither-${target}.tar.gz`);
  await rm(archive, { force: true });
  // Plain files and folders only; updaters refuse links in an archive.
  // Relative paths: Git Bash's tar reads a drive letter like D: as a host.
  execFileSync(
    "tar",
    ["-czf", basename(archive), "-C", relative(dirname(archive), output), "."],
    {
      cwd: dirname(archive),
      stdio: "inherit",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    }
  );
  console.log(`Archived ${archive}`);
}
console.log(`Built ${output} (${version}, ${origin})`);
