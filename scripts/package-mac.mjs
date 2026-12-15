// Usage: node scripts/package-mac.mjs VERSION ORIGIN [arm64|x64] [SIGNED_BUNDLE] [--out DIR]
// Installed apps accept updates only from the same certificate.
// SIGNED_BUNDLE only repackages an existing app.
// --out DIR writes the app and zip there, with no disk image, for update tests.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { bundleInfo, macUiBundle } from "../src/helper/bundle-info.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" } },
});
const [version, origin, arch = process.arch, source] = positionals;
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  new URL(origin).origin !== origin ||
  !["arm64", "x64"].includes(arch)
) {
  throw new Error(
    "Usage: package-mac.mjs VERSION ORIGIN [arm64|x64] [SIGNED_BUNDLE]"
  );
}
const target = `darwin-${arch}`;
const output = resolve(values.out ?? join("dist/mac", arch));
const helpers = values.out ? join(output, "helper") : resolve("dist/helper");
await mkdir(output, { recursive: true });
const app = join(output, "Hither.app");
await rm(app, { recursive: true, force: true });
if (source) {
  await cp(source, app, { recursive: true, verbatimSymlinks: true });
} else {
  if (process.platform !== "darwin" || arch !== process.arch) {
    throw new Error("Signing and smoke tests need a matching macOS runner");
  }
  const identity = process.env.HITHER_MAC_SIGN_IDENTITY;
  if (!identity || !/^[a-fA-F0-9]{40}$/.test(identity)) {
    throw new Error(
      "HITHER_MAC_SIGN_IDENTITY must be the signing certificate's SHA-1 fingerprint"
    );
  }
  const signing = ["--force", "--sign", identity];
  if (process.env.HITHER_MAC_SIGN_KEYCHAIN) {
    signing.push("--keychain", process.env.HITHER_MAC_SIGN_KEYCHAIN);
  }
  execFileSync(
    process.execPath,
    [
      "scripts/build-helper.mjs",
      "--target",
      target,
      "--version",
      version,
      "--origin",
      origin,
      "--out",
      helpers,
    ],
    { stdio: "inherit" }
  );
  const release = join(helpers, target);
  if (!existsSync(join(release, "hither-ui"))) {
    throw new Error(
      "A Mac release needs the native UI: run cargo build --release in native/ui first"
    );
  }
  const macos = join(app, "Contents/MacOS");
  const resources = join(app, "Contents/Resources");
  await mkdir(macos, { recursive: true });
  await mkdir(resources, { recursive: true });
  await copyFile("dist/mac-launcher", join(macos, "HitherLauncher"));
  await copyFile(join(release, "hither"), join(macos, "Hither"));
  const ui = join(app, macUiBundle);
  await mkdir(join(ui, "Contents/MacOS"), { recursive: true });
  await mkdir(join(ui, "Contents/Resources"), { recursive: true });
  await copyFile(
    join(release, "hither-ui"),
    join(ui, "Contents/MacOS/hither-ui")
  );
  await copyFile(
    "public/brand/AppIcon.icns",
    join(ui, "Contents/Resources/AppIcon.icns")
  );
  await writeFile(
    join(ui, "Contents/Info.plist"),
    bundleInfo({
      identifier: "computer.hither.ui",
      executable: "hither-ui",
      version,
    })
  );
  await cp(join(release, "tools"), join(resources, "tools"), {
    recursive: true,
  });
  await copyFile(
    join(release, "release.json"),
    join(resources, "release.json")
  );
  await copyFile("public/brand/AppIcon.icns", join(resources, "AppIcon.icns"));
  await writeFile(
    join(app, "Contents/Info.plist"),
    bundleInfo({
      identifier: "computer.hither.helper",
      executable: "HitherLauncher",
      version,
      connectLinks: true,
    })
  );
  const sign = (path, identifier) =>
    execFileSync("/usr/bin/codesign", [
      ...signing,
      "--identifier",
      identifier,
      "--requirements",
      // A leading "=" makes this the requirement text rather than a file path.
      `=designated => identifier "${identifier}" and certificate leaf = H"${identity}"`,
      path,
    ]);
  // Nested code first, then the bundle that seals it.
  for (const tool of await machOFiles(join(resources, "tools"))) {
    sign(tool, `computer.hither.tool.${tool.split("/").pop()}`);
  }
  sign(join(macos, "Hither"), "computer.hither.runtime");
  sign(ui, "computer.hither.ui");
  sign(join(macos, "HitherLauncher"), "computer.hither.launcher");
  sign(app, "computer.hither.helper");
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  // No config, grants, services or dialogs needed to smoke the executables.
  const smoke = {
    ...process.env,
    PATH: "/usr/bin:/bin",
    HITHER_NO_UPDATE: "1",
  };
  execFileSync(join(macos, "Hither"), ["--version"], {
    env: smoke,
    stdio: "inherit",
  });
  execFileSync(join(ui, "Contents/MacOS/hither-ui"), ["--version"], {
    env: smoke,
    stdio: "inherit",
  });
}
const filename = `Hither-mac-${arch}.zip`;
await rm(join(output, filename), { force: true });
// ditto keeps code signatures and extended attributes intact.
execFileSync(
  process.platform === "darwin" ? "/usr/bin/ditto" : "zip",
  process.platform === "darwin"
    ? ["-c", "-k", "--keepParent", "Hither.app", filename]
    : ["-q", "-r", "-y", filename, "Hither.app"],
  { cwd: output }
);
console.log(`Packaged ${join(output, filename)}`);
if (process.platform === "darwin" && !values.out) {
  // People download this one: the app beside a link to Applications.
  const image = join(output, `Hither-mac-${arch}.dmg`);
  const contents = join(output, "dmg");
  await rm(contents, { recursive: true, force: true });
  await mkdir(contents);
  execFileSync("/usr/bin/ditto", [app, join(contents, "Hither.app")]);
  await symlink("/Applications", join(contents, "Applications"));
  execFileSync(
    "/usr/bin/hdiutil",
    [
      "create",
      "-volname",
      "Hither",
      "-srcfolder",
      contents,
      "-fs",
      "HFS+",
      "-format",
      "UDZO",
      "-ov",
      image,
    ],
    { stdio: "inherit" }
  );
  await rm(contents, { recursive: true, force: true });
  console.log(`Packaged ${image}`);
}

async function machOFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) {
      continue;
    }
    const path = join(entry.parentPath, entry.name);
    if (((await stat(path)).mode & 0o111) === 0) {
      continue;
    }
    const header = execFileSync("/usr/bin/file", ["-b", path], {
      encoding: "utf-8",
    });
    if (header.includes("Mach-O")) {
      found.push(path);
    }
  }
  return found;
}
