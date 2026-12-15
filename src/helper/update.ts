import { execFile } from "node:child_process";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { promisify } from "node:util";

import { z } from "zod";

import {
  downloadPath,
  latestPath,
  newerRelease,
  releaseManifest,
  signedManifest,
} from "../shared/release";
import type { ReleaseArtifact } from "../shared/release";
import {
  beginUpdate,
  cancelUpdate,
  holdUpdateRecovery,
  updateIdle,
} from "./activity";
import { interactionBusy } from "./local-interaction";
import {
  installRoot,
  macBundleRoot,
  releaseInfo,
  releaseKey,
  releaseTarget,
} from "./release";
import { stateDir } from "./state";
import { nextUpdateCheck } from "./update-schedule";

const execute = promisify(execFile);
// DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw key follows.
const ed25519Spki = Buffer.from("302a300506032b6570032100", "hex");
const pendingPath = () => join(stateDir, "update-pending.json");
const resultPath = () => join(stateDir, "update-result.json");
const schedulePath = () => join(stateDir, "update-schedule.json");
const pendingSchema = z.object({
  previous: z.string(),
  next: z.string(),
  attempted: z.boolean(),
});

export interface AvailableRelease {
  version: string;
  artifact: ReleaseArtifact;
}
export type UpdateCheck = "current" | "ready" | "busy" | "scheduled";

async function verifiedManifest(origin: string, key: string) {
  const response = await fetch(`${origin}${latestPath}`, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error("release_manifest_unavailable");
  }
  const signed = signedManifest.parse(await response.json());
  const publicKey = createPublicKey({
    key: Buffer.concat([ed25519Spki, Buffer.from(key, "base64")]),
    format: "der",
    type: "spki",
  });
  if (
    !verify(
      null,
      Buffer.from(signed.manifest, "utf-8"),
      publicKey,
      Buffer.from(signed.signature, "base64")
    )
  ) {
    throw new Error("release_signature_invalid");
  }
  return releaseManifest.parse(JSON.parse(signed.manifest));
}

/** A newer signed release for this target, if there is one. */
async function latestRelease(
  origin: string,
  key = releaseKey,
  installed = releaseInfo()
): Promise<AvailableRelease | null> {
  if (!key || !installed) {
    throw new Error("updates_unavailable");
  }
  const manifest = await verifiedManifest(origin, key);
  if (manifest.origin !== installed.origin) {
    throw new Error("release_origin_mismatch");
  }
  const artifact =
    manifest.targets[installed.target as keyof typeof manifest.targets];
  const version = artifact?.version ?? manifest.version;
  if (!artifact || !newerRelease(version, installed.version)) {
    return null;
  }
  return { version, artifact };
}

/** Streams an archive to disk and checks its size and digest before use. */
export async function downloadArtifact(
  origin: string,
  release: AvailableRelease,
  destination: string
): Promise<void> {
  const response = await fetch(
    `${origin}${downloadPath(release.version, release.artifact.file)}`,
    { redirect: "error", signal: AbortSignal.timeout(10 * 60_000) }
  );
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) !== release.artifact.size
  ) {
    throw new Error("release_size_mismatch");
  }
  const hash = createHash("sha256");
  let size = 0;
  const body = Readable.fromWeb(response.body as WebReadableStream);
  body.on("data", (chunk: Buffer) => {
    size += chunk.length;
    hash.update(chunk);
  });
  await pipeline(body, createWriteStream(destination, { mode: 0o600 }));
  if (
    size !== release.artifact.size ||
    hash.digest("hex") !== release.artifact.sha256
  ) {
    throw new Error("release_checksum_mismatch");
  }
}

async function recordResult(result: string): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(
    resultPath(),
    JSON.stringify({ checkedAt: Date.now(), result }),
    { mode: 0o600 }
  );
}

/** Rejects archive entries that are links, devices or escape the folder. */
export function validateArchiveListing(verbose: string, names: string): void {
  const entries = names.trim().split("\n").filter(Boolean);
  if (
    entries.length === 0 ||
    entries.some(
      (name) =>
        name.startsWith("/") ||
        name.includes("\\") ||
        /^[a-zA-Z]:/.test(name) ||
        name.split("/").some((part) => part === "..")
    ) ||
    verbose
      .trim()
      .split("\n")
      .some((line) => line !== "" && !/^[-d]/.test(line))
  ) {
    throw new Error("unsafe_release_archive");
  }
}

const executableName = process.platform === "win32" ? "hither.exe" : "hither";

/** Extracts and checks a release folder beside the installed ones. */
async function stageFolder(
  root: string,
  release: AvailableRelease,
  archive: string
): Promise<string> {
  const releases = join(root, "releases");
  const target = join(releases, release.version);
  if (existsSync(join(target, ".verified"))) {
    return target;
  }
  const verbose = await execute("tar", ["-tvzf", archive], {
    maxBuffer: 16_000_000,
  });
  const names = await execute("tar", ["-tzf", archive], {
    maxBuffer: 16_000_000,
  });
  validateArchiveListing(verbose.stdout, names.stdout);
  const staging = join(releases, `.staging-${randomUUID()}`);
  await mkdir(staging, { recursive: true });
  try {
    await execute("tar", ["-xzf", archive, "-C", staging]);
    const info = z
      .object({ version: z.string(), origin: z.string(), target: z.string() })
      .parse(
        JSON.parse(await readFile(join(staging, "release.json"), "utf-8"))
      );
    const installed = releaseInfo()!;
    if (
      info.version !== release.version ||
      info.origin !== installed.origin ||
      info.target !== releaseTarget
    ) {
      throw new Error("release_configuration_mismatch");
    }
    // The new executable must start before it can replace this one.
    const check = await execute(join(staging, executableName), ["--version"], {
      timeout: 30_000,
      maxBuffer: 4096,
      env: { ...process.env, HITHER_NO_UPDATE: "1" },
    });
    if (check.stdout.trim().split(" ").at(-1) !== release.version) {
      throw new Error("release_self_check_failed");
    }
    await writeFile(join(staging, ".verified"), release.version);
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    return target;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

/** Points `current` at a release; services and launchers follow it on start. */
async function selectRelease(root: string, version: string) {
  const current = join(root, "current");
  if (process.platform === "win32") {
    // A junction needs no privilege; Windows cannot rename over one.
    await rm(current, { recursive: false, force: true });
    await symlink(join(root, "releases", version), current, "junction");
    return;
  }
  const temporary = join(root, `.current-${randomUUID()}`);
  await symlink(join("releases", version), temporary);
  await rename(temporary, current);
}

/** Keeps the running release and the one a rollback would restore. */
async function pruneReleases(root: string, keep: string[]): Promise<void> {
  for (const name of await readdir(join(root, "releases"))) {
    if (!keep.includes(name)) {
      await rm(join(root, "releases", name), { recursive: true, force: true });
    }
  }
}

export interface UpdatePlatform {
  stage: (release: AvailableRelease) => Promise<void>;
  /** Restarts into the staged release; false when the helper is busy. */
  apply: (asked: boolean) => Promise<boolean>;
  staged: () => boolean;
}

let stagedVersion: string | undefined;
let recovery: ReturnType<typeof setTimeout> | undefined;

function folderPlatform(root: string, exit: () => void): UpdatePlatform {
  return {
    staged: () => stagedVersion !== undefined,
    async stage(release) {
      const archive = join(root, `.download-${randomUUID()}.tar.gz`);
      try {
        await downloadArtifact(updateOrigin(), release, archive);
        await stageFolder(root, release, archive);
        stagedVersion = release.version;
      } finally {
        await rm(archive, { force: true });
      }
    },
    async apply(asked) {
      const installed = releaseInfo()!;
      if (!stagedVersion || (await interactionBusy()) || !beginUpdate(asked)) {
        return false;
      }
      try {
        await writeFile(
          pendingPath(),
          JSON.stringify({
            previous: installed.version,
            next: stagedVersion,
            attempted: false,
          }),
          { mode: 0o600 }
        );
        await selectRelease(root, stagedVersion);
      } catch (error) {
        await rm(pendingPath(), { force: true });
        cancelUpdate();
        throw error;
      }
      // The service manager restarts the helper from `current`.
      exit();
      return true;
    },
  };
}

let platform: UpdatePlatform | undefined;
let origin = "";
const updateOrigin = () => origin;

function updatesEnabled(): boolean {
  return (
    process.env.HITHER_NO_UPDATE !== "1" &&
    !existsSync(join(stateDir, "disable-updates")) &&
    releaseInfo() !== null &&
    releaseKey !== null &&
    process.env.HITHER_SERVICE_MANAGED === "1"
  );
}

/**
 * Finishes or rolls back an interrupted update before admitting calls. A new
 * release must connect within a minute of its first start; a second start
 * without connecting restores the previous release.
 */
async function resumeInstalledUpdate(
  root: string,
  exit: () => void
): Promise<void> {
  if (!existsSync(pendingPath())) {
    return;
  }
  const pending = pendingSchema.parse(
    JSON.parse(await readFile(pendingPath(), "utf-8"))
  );
  const running = releaseInfo()!.version;
  if (running !== pending.next) {
    await rm(pendingPath(), { force: true });
    return;
  }
  const rollBack = async () => {
    await selectRelease(root, pending.previous);
    await rm(pendingPath(), { force: true });
    await recordResult("rolled_back");
    exit();
  };
  if (pending.attempted) {
    await rollBack();
    return;
  }
  holdUpdateRecovery();
  await writeFile(
    pendingPath(),
    JSON.stringify({ ...pending, attempted: true }),
    { mode: 0o600 }
  );
  recovery = setTimeout(() => {
    void rollBack().catch((error: unknown) => {
      console.error("update_rollback_failed", error);
      process.exit(1);
    });
  }, 60_000);
}

/** The new release reached the service: keep it and drop older releases. */
export async function updateConnected(): Promise<void> {
  if (recovery === undefined) {
    return;
  }
  clearTimeout(recovery);
  recovery = undefined;
  const pending = pendingSchema.safeParse(
    JSON.parse(await readFile(pendingPath(), "utf-8").catch(() => "null"))
  );
  await rm(pendingPath(), { force: true });
  await recordResult("updated");
  const root = installRoot();
  if (root && pending.success) {
    await pruneReleases(root, [pending.data.next, pending.data.previous]);
  }
  cancelUpdate();
}

let checking: Promise<UpdateCheck> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

async function runCheck(manual: boolean): Promise<UpdateCheck> {
  if (!platform) {
    throw new Error(
      "Update checking is unavailable for this installation. Install Hither again from the setup page."
    );
  }
  if (!platform.staged()) {
    const release = await latestRelease(origin);
    await writeFile(
      schedulePath(),
      JSON.stringify({ next: nextUpdateCheck() }),
      { mode: 0o600 }
    );
    if (!release) {
      await recordResult("current");
      return "current";
    }
    await platform.stage(release);
    await recordResult("staged");
  }
  // A manual check reports the staged update; the person restarts it.
  if (manual) {
    return "ready";
  }
  if (!updateIdle() || (await interactionBusy())) {
    return "busy";
  }
  return (await platform.apply(false)) ? "ready" : "busy";
}

/** Checks now: a manual request, or the service saying this helper is too old. */
export async function checkForUpdate(manual = true): Promise<UpdateCheck> {
  checking ??= runCheck(manual)
    .catch(async (error: unknown) => {
      await recordResult(error instanceof Error ? error.message : "failed");
      throw error;
    })
    .finally(() => {
      checking = undefined;
    });
  return await checking;
}

async function scheduleNext(): Promise<void> {
  const saved = z
    .object({ next: z.number() })
    .safeParse(
      JSON.parse(await readFile(schedulePath(), "utf-8").catch(() => "{}"))
    );
  const next = saved.success ? saved.data.next : 0;
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      scheduledCheck()
        .then(scheduleNext)
        .catch((error: unknown) => {
          console.error("update_schedule_failed", error);
        });
    },
    Math.min(Math.max(0, next - Date.now()), 2 ** 31 - 1)
  );
  timer.unref();
}

async function scheduledCheck(): Promise<void> {
  let retryIn: number | undefined;
  try {
    // Busy and staged updates retry soon; otherwise wait for the schedule.
    if ((await checkForUpdate(false)) !== "current") {
      retryIn = 10 * 60_000;
    }
  } catch (error) {
    console.error("update_failed", error);
    // A failed check waits an hour rather than retrying at once.
    retryIn = 60 * 60_000;
  }
  if (retryIn !== undefined) {
    await writeFile(
      schedulePath(),
      JSON.stringify({ next: Date.now() + retryIn }),
      { mode: 0o600 }
    ).catch((error: unknown) => {
      console.error("update_schedule_failed", error);
    });
  }
}

/**
 * Starts the one update schedule, independent of reconnects. `macPlatform`
 * supplies the signed-bundle swap; installed folders use `current`.
 */
export async function startUpdates(
  serviceOrigin: string,
  macPlatform?: UpdatePlatform,
  exit: () => void = () => process.exit(1)
): Promise<void> {
  origin = serviceOrigin;
  const root = installRoot();
  if (macBundleRoot()) {
    platform = macPlatform;
  } else if (root) {
    platform = folderPlatform(root, exit);
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await resumeInstalledUpdate(root, exit);
  }
  if (!updatesEnabled()) {
    platform = undefined;
  }
  if (platform) {
    await scheduleNext();
  }
}

function updateStaged(): boolean {
  return platform?.staged() ?? false;
}

/** Applies a staged update the person asked for. */
export async function restartToUpdate(): Promise<void> {
  if (!platform?.staged()) {
    throw new Error("No update is staged. Choose Check for updates.");
  }
  if (!(await platform.apply(true))) {
    throw new Error(
      "An agent is using Hither. Try again when its work finishes."
    );
  }
}

export async function updateStatus() {
  const lastUpdateCheck: unknown = existsSync(resultPath())
    ? JSON.parse(await readFile(resultPath(), "utf-8"))
    : null;
  return {
    version: releaseInfo()?.version ?? null,
    lastUpdateCheck,
    updateStaged: updateStaged(),
  };
}
