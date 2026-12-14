import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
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
    "PASS: relocated Mac app startup, external state, bundled UI and tools, and real Foundation replacement/restore with quoted paths"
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
