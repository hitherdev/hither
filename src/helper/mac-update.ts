import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  rename,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { archivePath, macRelease, newerRelease } from "../shared/mac-release";
import {
  beginUpdate,
  cancelUpdate,
  holdUpdateRecovery,
  updateIdle,
} from "./activity";
import { waitForFile } from "./file-event";
import { claimInteraction, interactionBusy } from "./local-interaction";
import { macBundleRoot } from "./mac-app";
import { helperBundleIdentifier } from "./os-runtime";
import { xmlEscape } from "./service";
import { baseUrl, stateDir } from "./state";
import { nextUpdateCheck } from "./update-schedule";

const execute = promisify(execFile);
function verifyArchive(
  bytes: Buffer,
  expected: { size: number; sha256: string }
): void {
  if (
    bytes.length !== expected.size ||
    createHash("sha256").update(bytes).digest("hex") !== expected.sha256
  ) {
    throw new Error("release_checksum_mismatch");
  }
}
function validateArchivePaths(list: string): void {
  const paths = list.trim().split("\n");
  if (
    !paths.length ||
    paths.some(
      (path) =>
        !path.startsWith("Hither.app/") ||
        path.includes("\\") ||
        path.split("/").some((part) => part === ".." || part === ".")
    )
  ) {
    throw new Error("unsafe_release_archive");
  }
}
async function rejectLinks(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) {
    throw new Error("release_symlink_refused");
  }
  if (info.isDirectory()) {
    for (const entry of await readdir(path)) {
      await rejectLinks(join(path, entry));
    }
  }
}
async function stageRelease(work: string, current: string) {
  const response = await fetch(`${baseUrl}/checksums.json`, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("release_manifest_unavailable");
  }
  const json: unknown = await response.json();
  const release = macRelease.parse((json as { mac?: unknown }).mac);
  if (
    release.origin !== baseUrl ||
    !newerRelease(release.version, process.env.HITHER_APP_VERSION!)
  ) {
    return null;
  }
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new Error("unsupported_release_architecture");
  }
  const expected = release.architectures[process.arch];
  const download = await fetch(
    `${baseUrl}${archivePath(release.version, process.arch)}`,
    { redirect: "error", signal: AbortSignal.timeout(120_000) }
  );
  if (
    !download.ok ||
    Number(download.headers.get("content-length")) !== expected.size
  ) {
    throw new Error("release_size_mismatch");
  }
  const bytes = Buffer.from(await download.arrayBuffer());
  verifyArchive(bytes, expected);
  const zip = join(work, "release.zip");
  await writeFile(zip, bytes);
  const { stdout } = await execute("/usr/bin/unzip", ["-Z1", zip], {
    maxBuffer: 4_000_000,
  });
  validateArchivePaths(stdout);
  // Inspect Unix entry modes before extraction: ditto must never follow links.
  const listing = await execute("/usr/bin/zipinfo", ["-l", zip], {
    maxBuffer: 4_000_000,
  });
  if (/^l/m.test(listing.stdout)) {
    throw new Error("release_symlink_refused");
  }
  await execute("/usr/bin/ditto", ["-xk", zip, work]);
  const staged = join(work, "Hither.app");
  await rejectLinks(staged);
  await validateBundle(staged, release.version);
  await verifyBundleSignature(staged, current);
  const sibling = join(dirname(current), `Hither.staged-${randomUUID()}.app`);
  await rename(staged, sibling);
  return { staged: sibling, version: release.version, current };
}
async function launchUpdater(
  work: string,
  release: { staged: string; version: string; current: string }
) {
  const nonce = randomUUID();
  const suffix =
    stateDir === join(homedir(), ".hither")
      ? ""
      : `-${createHash("sha256").update(stateDir).digest("hex").slice(0, 12)}`;
  const job = `dev.hither.updater${suffix}`;
  const service = join(
    homedir(),
    `Library/LaunchAgents/dev.hither.daemon${suffix}.plist`
  );
  const executable = join(work, "updater");
  await cp(process.execPath, executable);
  const plan = join(work, "plan.json");
  await writeFile(
    plan,
    JSON.stringify({
      ...release,
      backup: join(dirname(release.current), `Hither.previous-${nonce}.app`),
      service,
      nonce,
      job,
    }),
    { mode: 0o600 }
  );
  const plist = join(work, "updater.plist");
  const env = `<key>EnvironmentVariables</key><dict><key>HITHER_STATE_DIR</key><string>${xmlEscape(stateDir)}</string><key>HITHER_UPDATER</key><string>1</string></dict>`;
  await writeFile(
    plist,
    `<plist version="1.0"><dict><key>Label</key><string>${job}</string>${env}<key>ProgramArguments</key><array>${[executable, "update-apply", plan].map((arg) => `<string>${xmlEscape(arg)}</string>`).join("")}</array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>60</integer></dict></plist>`
  );
  await execute("/bin/launchctl", [
    "bootstrap",
    `gui/${process.getuid!()}`,
    plist,
  ]);
  await waitForFile(join(work, "started"), () => true, 10_000);
}
let pendingUpdate:
  | {
      work: string;
      release: { staged: string; version: string; current: string };
    }
  | undefined;
let checking = false;
let checkRequested = false;
export const macUpdateStaged = () => Boolean(pendingUpdate);
export async function restartToUpdate() {
  if (!pendingUpdate) {
    throw new Error("No update is staged. Choose Check for updates.");
  }
  if ((await interactionBusy()) || !beginUpdate()) {
    throw new Error(
      "Hither is busy or was recently active. Wait until calls and Terminal sessions finish and Hither has been idle for five minutes, then try again."
    );
  }
  let unlock: (() => Promise<void>) | undefined;
  try {
    unlock = await claimInteraction();
    await launchUpdater(pendingUpdate.work, pendingUpdate.release);
    pendingUpdate = undefined;
  } catch (error) {
    cancelUpdate();
    await unlock?.();
    throw error;
  }
}
export async function checkMacUpdate() {
  checkRequested = true;
  if (
    checking ||
    process.platform !== "darwin" ||
    !macBundleRoot() ||
    !process.env.HITHER_APP_VERSION ||
    process.env.HITHER_NO_UPDATE === "1" ||
    existsSync(join(stateDir, "disable-updates"))
  ) {
    throw new Error(
      "Update checking is unavailable, disabled, or already in progress."
    );
  }
  checking = true;
  try {
    return await checkUpdate(true);
  } finally {
    checking = false;
  }
}
async function checkUpdate(
  manual = false
): Promise<"busy" | "ready" | "current" | "scheduled"> {
  if (pendingUpdate) {
    if (!updateIdle() || (await interactionBusy())) {
      return "busy";
    }
    if (!manual) {
      await restartToUpdate();
    }
    return "ready";
  }
  await cleanFinishedUpdates();
  const schedule = join(stateDir, "update-schedule.json");
  const saved = z
    .object({ next: z.number() })
    .parse(
      JSON.parse(await readFile(schedule, "utf-8").catch(() => '{"next":0}'))
    );
  const force = manual || checkRequested;
  if (!force && !updateIdle()) {
    return "busy";
  }
  if (checkScheduled(force, saved.next)) {
    return "scheduled";
  }
  const result = await stageUpdate();
  checkRequested = false;
  await writeFile(schedule, JSON.stringify({ next: nextUpdateCheck() }), {
    mode: 0o600,
  });
  return result;
}

async function stageUpdate(): Promise<"ready" | "current"> {
  const current = macBundleRoot()!;
  await cleanStagedBundles(dirname(current));
  const work = await mkdtemp(join(dirname(current), ".update-"));
  let handedOff = false;
  let staged: string | undefined;
  try {
    const release = await stageRelease(work, current);
    staged = release?.staged;
    if (release) {
      pendingUpdate = { work, release };
      handedOff = true;
    }
    return release ? "ready" : "current";
  } finally {
    if (!handedOff) {
      cancelUpdate();
      if (staged) {
        await rm(staged, { recursive: true, force: true });
      }
      await rm(work, { recursive: true, force: true });
    }
  }
}
export async function startMacUpdates(): Promise<void> {
  if (
    process.platform !== "darwin" ||
    !macBundleRoot() ||
    !process.env.HITHER_APP_VERSION
  ) {
    return;
  }
  if (await resumeInterruptedUpdate()) {
    return;
  }
  await cleanStagedBundles(dirname(macBundleRoot()!));
  const expected = join(stateDir, "update-expect.json");
  if (existsSync(expected)) {
    const value = z
      .object({ version: z.string(), nonce: z.string() })
      .parse(JSON.parse(await readFile(expected, "utf-8")));
    if (value.version === process.env.HITHER_APP_VERSION) {
      await writeFile(
        join(stateDir, "update-ready.json.tmp"),
        JSON.stringify({ ...value, pid: process.pid }),
        { mode: 0o600 }
      );
      await rename(
        join(stateDir, "update-ready.json.tmp"),
        join(stateDir, "update-ready.json")
      );
    }
  }
  if (
    process.env.HITHER_NO_UPDATE === "1" ||
    existsSync(join(stateDir, "disable-updates"))
  ) {
    return;
  }
  const timer = setInterval(() => {
    if (checking) {
      return;
    }
    checking = true;
    void checkUpdate()
      .catch((error: unknown) => console.error("update_failed", error))
      .finally(() => {
        checking = false;
      });
  }, 60_000);
  timer.unref();
}

// The installed, signed bundle is the trust anchor; the download cannot choose it.
async function verifyBundleSignature(staged: string, current: string) {
  const work = await mkdtemp(join(stateDir, "signature-"));
  try {
    const fingerprint = async (bundle: string, name: string) => {
      const prefix = join(work, name);
      await execute("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        bundle,
      ]);
      await execute("/usr/bin/codesign", [
        "--display",
        "--extract-certificates",
        prefix,
        bundle,
      ]).catch((error: unknown) => {
        throw new Error(
          "release_signer_mismatch: could not extract signing certificate",
          { cause: error }
        );
      });
      if (!existsSync(`${prefix}0`)) {
        throw new Error(
          "release_signer_mismatch: bundle has no signing certificate; reinstall once from the setup command after the first signed release"
        );
      }
      return createHash("sha256")
        .update(await readFile(`${prefix}0`))
        .digest("hex");
    };
    const pinned = await fingerprint(current, "current");
    if ((await fingerprint(staged, "staged")) !== pinned) {
      throw new Error("release_signer_mismatch");
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function validateBundle(staged: string, version: string) {
  const info = await execute("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleIdentifier",
    join(staged, "Contents/Info.plist"),
  ]);
  if (info.stdout.trim() !== helperBundleIdentifier) {
    throw new Error("release_bundle_identity_mismatch");
  }
  const config = z
    .object({
      origin: z.string(),
      version: z.string(),
      architecture: z.string(),
    })
    .parse(
      JSON.parse(
        await readFile(join(staged, "Contents/Resources/release.json"), "utf-8")
      )
    );
  if (
    config.origin !== baseUrl ||
    config.version !== version ||
    config.architecture !== process.arch
  ) {
    throw new Error("release_configuration_mismatch");
  }
  const binary = join(staged, "Contents/MacOS/Hither");
  const arch = await execute("/usr/bin/lipo", ["-archs", binary]);
  if (arch.stdout.trim() !== (process.arch === "x64" ? "x86_64" : "arm64")) {
    throw new Error("release_architecture_mismatch");
  }
  await execute("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    staged,
  ]);
}

async function cleanStagedBundles(root: string): Promise<void> {
  const entries = await readdir(root);
  const protectedPaths = new Set([pendingUpdate?.release.staged]);
  for (const name of entries) {
    if (!name.startsWith(".update-")) {
      continue;
    }
    const plan = join(root, name, "plan.json");
    if (existsSync(plan)) {
      const value = z
        .object({ staged: z.string() })
        .parse(JSON.parse(await readFile(plan, "utf-8")));
      protectedPaths.add(value.staged);
    }
  }
  for (const name of entries) {
    if (
      !/^Hither\.staged-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.app$/.test(
        name
      )
    ) {
      continue;
    }
    const path = join(root, name);
    if (!protectedPaths.has(path)) {
      await rm(path, { recursive: true, force: true });
    }
  }
}

async function cleanFinishedUpdates() {
  const root = dirname(macBundleRoot()!);
  for (const name of await readdir(root)) {
    if (!name.startsWith(".update-")) {
      continue;
    }
    const work = join(root, name);
    const path = join(work, "plan.json.finished");
    if (!existsSync(path)) {
      continue;
    }
    const { job, staged } = z
      .object({
        staged: z.string(),
        job: z.string().regex(/^dev\.hither\.updater(?:-[a-f0-9]{12})?$/),
      })
      .parse(JSON.parse(await readFile(path, "utf-8")));
    await execute("/bin/launchctl", [
      "bootout",
      `gui/${process.getuid!()}/${job}`,
    ]).catch(() => {
      /* Exited job may have been unloaded already. */
    });
    if (dirname(staged) === root) {
      await rm(staged, { recursive: true, force: true });
    }
    await rm(work, { recursive: true, force: true });
  }
}

async function resumeInterruptedUpdate(
  root = dirname(macBundleRoot()!)
): Promise<boolean> {
  for (const name of await readdir(root)) {
    if (!name.startsWith(".update-")) {
      continue;
    }
    const work = join(root, name);
    const path = join(work, "plan.json");
    if (!existsSync(path)) {
      continue;
    }
    const { job } = z
      .object({
        job: z.string().regex(/^dev\.hither\.updater(?:-[a-f0-9]{12})?$/),
      })
      .parse(JSON.parse(await readFile(path, "utf-8")));
    // The temporary job survives process crashes through KeepAlive. After a
    // login the normal helper restores that job from its private on-disk plan.
    try {
      await execute("/bin/launchctl", [
        "print",
        `gui/${process.getuid!()}/${job}`,
      ]);
      return false;
    } catch {
      await execute("/bin/launchctl", [
        "bootstrap",
        `gui/${process.getuid!()}`,
        join(work, "updater.plist"),
      ]);
    }
    holdUpdateRecovery();
    return true;
  }
  return false;
}

function checkScheduled(manual: boolean, next: number) {
  return !manual && next > Date.now();
}
