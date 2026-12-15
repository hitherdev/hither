import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { macScript } from "../../src/helper/consent-dialog.ts";
import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

if (process.platform !== "darwin") {
  throw new Error("Run this smoke test on a matching macOS runner");
}
const original = resolve(`dist/mac/${process.arch}/Hither.app`);
const directory = await mkdtemp(join(tmpdir(), "hither-release-"));
const moved = join(directory, 'Moved " Hither.app');
await rename(original, moved);
let helper;
try {
  const state = join(directory, "state");
  await mkdir(state);
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({
      url: "https://example.com",
      deviceId: "fixture-computer",
      name: "Fixture",
      token: "fixture-only",
    })
  );
  const env = {
    ...process.env,
    PATH: "/usr/bin:/bin",
    HITHER_STATE_DIR: state,
    HITHER_NO_UPDATE: "1",
  };
  const binary = join(moved, "Contents/MacOS/Hither");
  execFileSync(join(moved, "Contents/MacOS/HitherLauncher"), ["--smoke"], {
    env,
  });
  // --smoke skips the first-run prompt. Execute its actual AppleScript too:
  // osacompile accepts assignments to read-only properties that fail at runtime.
  const prompt = execFileSync(
    "/usr/bin/osascript",
    [
      "-e",
      macScript.replaceAll("giving up after 300", "giving up after 1"),
      "code",
      "Hither setup check",
      "Allow",
      "No",
    ],
    { env, encoding: "utf-8", timeout: 10_000 }
  );
  assert.equal(prompt.trim(), "", "unanswered setup grants nothing");
  const info = (key) =>
    execFileSync(
      "/usr/bin/plutil",
      ["-extract", key, "raw", "-o", "-", join(moved, "Contents/Info.plist")],
      { encoding: "utf-8" }
    ).trim();
  assert.equal(
    info("CFBundleExecutable"),
    "HitherLauncher",
    "LaunchServices starts the AppKit host"
  );
  assert.equal(
    info("CFBundleURLTypes.0.CFBundleURLSchemes.0"),
    "hither",
    "bundle registers the Hither URL scheme"
  );
  assert.equal(
    info("CFBundleShortVersionString"),
    JSON.parse(
      await readFile(join(moved, "Contents/Resources/release.json"), "utf-8")
    ).version,
    "bundle carries the release version"
  );
  assert.deepEqual(
    await readFile(join(moved, "Contents/Resources/AppIcon.icns")),
    await readFile("public/brand/AppIcon.icns"),
    "bundle ships the brand app icon"
  );
  const module = join(directory, "replacement.mjs");
  await bundleTest(
    {
      ...virtualEntry(
        'export { serviceBundle } from "./src/helper/mac-install.ts"; export { replaceBundle } from "./src/helper/mac-update-apply.ts"; export { waitForFile } from "./src/helper/file-event.ts";'
      ),
      platform: "node",
    },
    {
      format: "es",
      file: module,
      codeSplitting: false,
    }
  );
  const { serviceBundle, replaceBundle, waitForFile } = await import(module);
  // An old Node runtime at this path used to interpret "service" as /service.
  const legacy = join(state, "app/Hither.app");
  const runtime = join(legacy, "Contents/MacOS/Hither");
  await mkdir(join(legacy, "Contents/MacOS"), { recursive: true });
  await writeFile(runtime, "stale Node runtime");
  const applications = join(
    await realpath(directory),
    "Applications/Hither.app"
  );
  assert.equal(
    await serviceBundle(applications, directory, state),
    applications
  );
  assert.equal(await readFile(runtime, "utf-8"), "stale Node runtime");
  assert.equal(await serviceBundle(moved, directory, state), legacy);
  assert.match(
    execFileSync(runtime, ["--version"], { env, encoding: "utf-8" }),
    /^hither protocol /
  );
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", legacy]);
  helper = spawn(binary, ["run"], {
    env: { ...env, HITHER_NO_TRAY: "1" },
    stdio: "ignore",
  });
  await waitForFile(
    join(state, "local-control.json"),
    (value) => typeof value.port === "number",
    10_000
  );
  const status = JSON.parse(
    execFileSync(binary, ["status"], { env, encoding: "utf-8", cwd: directory })
  );
  assert.equal(
    status.deviceId,
    "fixture-computer",
    "moved app reads external credentials without system Node"
  );
  assert.match(
    execFileSync(join(moved, "Contents/MacOS/hither-ui"), ["--version"], {
      env,
      encoding: "utf-8",
    }),
    /^hither-ui protocol \d+/,
    "bundle ships the native UI"
  );
  assert.match(
    execFileSync(
      join(
        moved,
        `Contents/Resources/tools/agent-desktop/bin/agent-desktop-darwin-${process.arch}`
      ),
      ["--version"],
      { env, encoding: "utf-8" }
    ),
    /\d+\.\d+\.\d+/,
    "bundle ships the pinned desktop tool, with no runtime install"
  );
  // The last published release runs as a real launchd service; installing
  // this build over it must leave only this build running.
  const published = await fetch("https://hither.dev/downloads/latest.json");
  const manifest = JSON.parse((await published.json()).manifest);
  const { file } = manifest.targets[`darwin-${process.arch}`];
  const previousZip = join(directory, "previous.zip");
  await writeFile(
    previousZip,
    Buffer.from(
      await (
        await fetch(`https://hither.dev/downloads/${manifest.version}/${file}`)
      ).arrayBuffer()
    )
  );
  const userHome = join(await realpath(directory), "home");
  const upgradeState = join(userHome, ".hither-test");
  await mkdir(join(upgradeState, "app"), { recursive: true });
  execFileSync("/usr/bin/ditto", [
    "-xk",
    previousZip,
    join(upgradeState, "app"),
  ]);
  await writeFile(
    join(upgradeState, "device.json"),
    JSON.stringify({
      url: "http://127.0.0.1:9",
      deviceId: "fixture",
      name: "Fixture",
      token: "fixture-only",
    })
  );
  const upgradeEnv = {
    ...process.env,
    HOME: userHome,
    HITHER_STATE_DIR: upgradeState,
    HITHER_URL: "http://127.0.0.1:9",
    HITHER_NO_UPDATE: "1",
  };
  const hither = (app, args) =>
    execFileSync(join(app, "Contents/MacOS/Hither"), args, {
      env: upgradeEnv,
      encoding: "utf-8",
      timeout: 90_000,
    });
  const previousApp = join(upgradeState, "app/Hither.app");
  const serviceStatus = async (version) => {
    for (let i = 0; i < 150; i++) {
      try {
        const value = JSON.parse(hither(binaryApp, ["status"]));
        if (value.appVersion === version && value.pid) {
          return value;
        }
      } catch {}
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(`Hither ${version} never answered`);
  };
  const binaryApp = moved;
  const label = `dev.hither.daemon-${createHash("sha256").update(upgradeState).digest("hex").slice(0, 12)}`;
  const thisVersion = info("CFBundleShortVersionString");
  try {
    hither(previousApp, ["service", "install"]);
    const before = await serviceStatus(manifest.version);
    hither(moved, ["service", "install"]);
    const after = await serviceStatus(thisVersion);
    assert.notEqual(after.pid, before.pid);
    assert.throws(() => process.kill(before.pid, 0), "the old helper is gone");
    await assert.rejects(readFile(join(previousApp, "Contents/Info.plist")));
  } finally {
    try {
      execFileSync("/bin/launchctl", [
        "bootout",
        `gui/${process.getuid()}/${label}`,
      ]);
    } catch {}
  }
  // Opened from a disk image, the app lands in Applications; an older
  // download opened later leaves the newer one in place.
  const shared = join(directory, "Shared Applications");
  await mkdir(shared);
  const defaultState = join(directory, ".hither");
  const placed = join(shared, "Hither.app");
  assert.equal(
    await serviceBundle(moved, directory, defaultState, shared),
    placed
  );
  const metadata = join(placed, "Contents/Resources/release.json");
  await writeFile(
    metadata,
    JSON.stringify({
      ...JSON.parse(await readFile(metadata, "utf-8")),
      version: "99.0.0",
    })
  );
  assert.equal(
    await serviceBundle(moved, directory, defaultState, shared),
    placed
  );
  assert.equal(JSON.parse(await readFile(metadata, "utf-8")).version, "99.0.0");
  const volume = join(directory, "volume");
  execFileSync("/usr/bin/hdiutil", [
    "attach",
    resolve(`dist/mac/${process.arch}/Hither-mac-${process.arch}.dmg`),
    "-readonly",
    "-nobrowse",
    "-mountpoint",
    volume,
  ]);
  try {
    execFileSync("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      join(volume, "Hither.app"),
    ]);
    assert.equal(
      await readlink(join(volume, "Applications")),
      "/Applications",
      "the disk image offers Applications beside the app"
    );
  } finally {
    execFileSync("/usr/bin/hdiutil", ["detach", volume, "-force"]);
  }
  const current = join(directory, 'current " &.app');
  const staged = join(directory, 'next " &.app');
  const backup = join(directory, 'previous " &.app');
  for (const path of [current, staged]) {
    await mkdir(path);
  }
  await writeFile(join(current, "version"), "old");
  await writeFile(join(staged, "version"), "new");
  await replaceBundle(current, staged, backup);
  assert.equal(await readFile(join(current, "version"), "utf-8"), "new");
  assert.equal(await readFile(join(backup, "version"), "utf-8"), "old");
  await replaceBundle(current, backup, join(directory, "failed.app"));
  assert.equal(
    await readFile(join(current, "version"), "utf-8"),
    "old",
    "real Foundation replacement can restore previous bundle"
  );
  console.log(
    "PASS: relocated Mac app startup, external state, replacing the live published release, one Applications copy, bundled UI and tools, and real Foundation replacement/restore with quoted paths"
  );
} finally {
  if (helper?.exitCode === null) {
    const ended = once(helper, "exit");
    helper.kill();
    await ended;
  }
  await rename(moved, original);
  await rm(directory, { recursive: true, force: true });
}
