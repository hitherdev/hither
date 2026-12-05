import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { rolldown } from "rolldown";

import { bundleInfo } from "../src/helper/bundle-info.ts";
import { fetchTray } from "./fetch-tray.mjs";

// Assembly also accepts a previously built/signed bundle on Linux.
const [version, origin, arch = process.arch, source] = process.argv.slice(2);
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  new URL(origin).origin !== origin ||
  !["arm64", "x64"].includes(arch)
) {
  throw new Error(
    "Usage: package-mac.mjs VERSION ORIGIN [arm64|x64] [SIGNED_BUNDLE]"
  );
}
const appIcon = "public/brand/AppIcon.icns";
const output = resolve("dist/mac", arch);
await mkdir(output, { recursive: true });
const app = join(output, "Hither.app");
await rm(app, { recursive: true, force: true });
if (source) {
  await cp(source, app, { recursive: true });
} else {
  if (process.platform !== "darwin" || arch !== process.arch) {
    throw new Error("SEA build/sign/smoke requires a matching macOS runner");
  }
  const identity = process.env.HITHER_MAC_SIGN_IDENTITY;
  if (!identity || identity === "-") {
    throw new Error(
      "HITHER_MAC_SIGN_IDENTITY must name the stable signing certificate"
    );
  }
  const signing = ["--force", "--sign", identity];
  if (!/^[a-fA-F0-9]{40}$/.test(identity)) {
    throw new Error(
      "HITHER_MAC_SIGN_IDENTITY must be the certificate SHA-1 fingerprint"
    );
  }
  if (process.env.HITHER_MAC_SIGN_KEYCHAIN) {
    signing.push("--keychain", process.env.HITHER_MAC_SIGN_KEYCHAIN);
  }
  const nodePrefix = await pinnedNodePrefix();
  const entry = join(output, "main.mjs");
  {
    const bundle = await rolldown({
      input: ["src/helper/mac-main.ts"],
      platform: "node",
      transform: {
        target: "node26",
      },
    });
    try {
      await bundle.write({
        format: "es",
        file: entry,
        banner:
          "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
        codeSplitting: false,
      });
    } finally {
      await bundle.close();
    }
  }
  await mkdir(join(app, "Contents/MacOS"), { recursive: true });
  await mkdir(join(app, "Contents/Resources"), { recursive: true });
  await cp("dist/mac-launcher", join(app, "Contents/MacOS/HitherLauncher"));
  const config = join(output, "sea.json");
  const binary = join(app, "Contents/MacOS/Hither");
  await writeFile(
    config,
    JSON.stringify({
      main: entry,
      mainFormat: "module",
      output: binary,
      disableExperimentalSEAWarning: true,
      execArgvExtension: "none",
    })
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  await writeFile(
    join(app, "Contents/Info.plist"),
    bundleInfo({
      identifier: "computer.hither.helper",
      executable: "HitherLauncher",
      version,
      connectLinks: true,
    })
  );
  await copyFile(appIcon, join(app, "Contents/Resources/AppIcon.icns"));
  await writeFile(
    join(app, "Contents/Resources/release.json"),
    JSON.stringify({ version, origin, architecture: arch })
  );
  // Browser tooling uses private npm/npx, so a download needs no system Node.
  const privateRuntime = join(app, "Contents/Resources/runtime");
  await mkdir(join(privateRuntime, "bin"), { recursive: true });
  await mkdir(join(privateRuntime, "lib"), { recursive: true });
  await cp(join(nodePrefix, "bin/node"), join(privateRuntime, "bin/node"));
  await cp(
    join(nodePrefix, "lib/node_modules/npm"),
    join(privateRuntime, "lib/npm"),
    { recursive: true, dereference: true }
  );
  for (const tool of ["npm", "npx"]) {
    await writeFile(
      join(privateRuntime, "bin", tool),
      `#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/../lib/npm/bin/${tool}-cli.js" "$@"\n`
    );
    await chmod(join(privateRuntime, "bin", tool), 0o755);
  }
  await fetchTray(join(output, "tray"));
  const tray = join(app, "Contents/Resources/tray/Hither.app");
  await mkdir(join(tray, "Contents/MacOS"), { recursive: true });
  await mkdir(join(tray, "Contents/Resources"), { recursive: true });
  await cp(
    join(output, `tray/darwin-${arch}/tray`),
    join(tray, "Contents/MacOS/Hither")
  );
  await writeFile(
    join(tray, "Contents/Info.plist"),
    bundleInfo({ identifier: "computer.hither.tray" })
  );
  await copyFile(appIcon, join(tray, "Contents/Resources/AppIcon.icns"));
  const identities = new Map([
    [join(privateRuntime, "bin/node"), "computer.hither.node"],
    [binary, "computer.hither.runtime"],
    [join(app, "Contents/MacOS/HitherLauncher"), "computer.hither.launcher"],
    [tray, "computer.hither.tray"],
    [app, "computer.hither.helper"],
  ]);
  for (const [target, identifier] of identities) {
    execFileSync("/usr/bin/codesign", [
      ...signing,
      "--identifier",
      identifier,
      "--requirements",
      `designated => identifier "${identifier}" and certificate leaf = H"${identity}"`,
      target,
    ]);
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  // No config, grants, services or dialogs needed to smoke the executable.
  execFileSync(binary, ["help"], {
    env: { ...process.env, PATH: "/usr/bin:/bin", HITHER_NO_UPDATE: "1" },
    stdio: "inherit",
  });
}
const filename = `Hither-mac-${arch}.zip`;
await rm(join(output, filename), { force: true });
execFileSync("zip", ["-q", "-r", filename, "Hither.app"], { cwd: output });
const bytes = await readFile(join(output, filename));
await writeFile(
  join(output, "archive.json"),
  JSON.stringify({
    version,
    origin,
    architecture: arch,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  })
);

/**
 * The app ships this Node as its runtime and private npm, so it must be an
 * official Node matching package.json engines.node. Homebrew's Node links
 * against Homebrew libraries that a downloaded app can't load.
 */
async function pinnedNodePrefix() {
  const pkg = JSON.parse(await readFile("package.json", "utf-8"));
  const expectedMajor = /^(\d+)\./.exec(pkg.engines?.node ?? "")?.[1];
  const actualMajor = process.versions.node.split(".")[0];
  if (expectedMajor && actualMajor !== expectedMajor) {
    throw new Error(
      `Package with Node ${expectedMajor}.x from package.json; this is ${process.versions.node}`
    );
  }
  const executable = await realpath(process.execPath);
  if (/\/(Cellar|homebrew)\//i.test(executable)) {
    throw new Error(
      `Homebrew Node can't be shipped (${executable}). Install the official Node ${expectedMajor ?? "26"}.x build and run with it.`
    );
  }
  return dirname(dirname(executable));
}
