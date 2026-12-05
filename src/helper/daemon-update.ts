import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { helperProtocolVersion } from "../shared/protocol";
import { beginUpdate, cancelUpdate, holdUpdateRecovery } from "./activity";
import { interactionBusy } from "./local-interaction";
import { stateDir } from "./state";
import { nextUpdateCheck } from "./update-schedule";

const execute = promisify(execFile);
const manifestSchema = z.object({
  daemonSha256: z.string().regex(/^[a-f0-9]{64}$/),
  daemonSize: z.number().int().positive(),
});
const markerSchema = z.object({ attempted: z.boolean() });
const marker = join(stateDir, "daemon-update-pending.json");
const resultPath = join(stateDir, "daemon-update-result.json");
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
let staged: string | undefined;
let checking = false;
let next = 0;
let recovery: ReturnType<typeof setTimeout> | undefined;
const daemon = () => process.argv[1] ?? "";

async function download(url: string): Promise<Response> {
  const response = await fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error("daemon_update_download_failed");
  }
  return response;
}

async function stageDaemonUpdate(
  origin: string,
  file: string
): Promise<string | null> {
  const manifest = manifestSchema.parse(
    await (await download(`${origin}/checksums.json`)).json()
  );
  if (sha(await readFile(file)) === manifest.daemonSha256) {
    return null;
  }
  const temporary = `${file}.${randomUUID()}.mjs`;
  try {
    const bytes = Buffer.from(
      await (await download(`${origin}/hither-daemon.mjs`)).arrayBuffer()
    );
    if (
      bytes.length !== manifest.daemonSize ||
      sha(bytes) !== manifest.daemonSha256
    ) {
      throw new Error("daemon_update_checksum_mismatch");
    }
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    const result = await execute(process.execPath, [temporary, "--version"], {
      timeout: 10_000,
      maxBuffer: 4096,
    });
    if (!/^hither protocol \d+\s*$/.test(result.stdout)) {
      throw new Error("daemon_update_self_check_failed");
    }
    return temporary;
  } catch (error) {
    await rm(temporary, { force: true }).catch((cleanupError: unknown) =>
      console.error("daemon_staging_cleanup_failed", cleanupError)
    );
    throw error;
  }
}

async function applyDaemonUpdate(
  file: string,
  temporary: string,
  exit: () => void = () => process.exit(1)
): Promise<boolean> {
  if ((await interactionBusy()) || !beginUpdate()) {
    return false;
  }
  try {
    await copyFile(file, `${file}.previous`);
    await writeFile(marker, JSON.stringify({ attempted: false }), {
      mode: 0o600,
    });
    await rename(temporary, file);
    exit();
    return true;
  } catch (error) {
    await rm(marker, { force: true }).catch((cleanupError: unknown) =>
      console.error("daemon_marker_cleanup_failed", cleanupError)
    );
    cancelUpdate();
    throw error;
  }
}

async function restoreDaemon(file: string, exit: () => void): Promise<void> {
  await rename(`${file}.previous`, file);
  await rm(marker, { force: true });
  await recordUpdateCheck("rolled_back");
  exit();
}

export async function daemonConnected(): Promise<void> {
  if (recovery === undefined) {
    return;
  }
  clearTimeout(recovery);
  await rm(marker, { force: true });
  recovery = undefined;
  cancelUpdate();
}

function daemonUpdatesEnabled(): boolean {
  return (
    process.platform !== "darwin" &&
    process.env.HITHER_NO_UPDATE !== "1" &&
    process.env.HITHER_SERVICE_MANAGED === "1" &&
    basename(daemon() ?? "") === "hither-daemon.mjs"
  );
}

async function recordUpdateCheck(result: string): Promise<void> {
  await writeFile(
    resultPath,
    JSON.stringify({ checkedAt: Date.now(), result }),
    { mode: 0o600 }
  );
}

async function stageNextDaemon(origin: string): Promise<void> {
  next = nextUpdateCheck();
  staged = (await stageDaemonUpdate(origin, daemon())) ?? undefined;
  await recordUpdateCheck(staged ? "staged" : "current");
}

async function recordUpdateFailure(error: unknown): Promise<void> {
  console.error("daemon_update_failed", error);
  await recordUpdateCheck(error instanceof Error ? error.message : "failed");
}

export async function checkDaemonUpdate(
  origin: string,
  force = false
): Promise<void> {
  if (!daemonUpdatesEnabled() || recovery !== undefined || checking) {
    return;
  }
  checking = true;
  try {
    if (staged) {
      if (await applyDaemonUpdate(daemon(), staged)) {
        staged = undefined;
      }
      return;
    }
    if (!force && Date.now() < next) {
      return;
    }
    await stageNextDaemon(origin);
  } catch (error) {
    await recordUpdateFailure(error);
  } finally {
    checking = false;
  }
}

async function resumeDaemonUpdate(
  file: string,
  exit: () => void = () => process.exit(1)
): Promise<void> {
  if (existsSync(marker)) {
    const pending = markerSchema.parse(
      JSON.parse(await readFile(marker, "utf-8"))
    );
    if (pending.attempted) {
      return await restoreDaemon(file, exit);
    }
    holdUpdateRecovery();
    await writeFile(marker, JSON.stringify({ attempted: true }), {
      mode: 0o600,
    });
    recovery = setTimeout(() => {
      void restoreDaemon(file, exit).catch((error: unknown) => {
        console.error("daemon_restore_failed", error);
        process.exit(1);
      });
    }, 60_000);
  }
}

export async function startDaemonUpdates(origin: string): Promise<void> {
  if (!daemonUpdatesEnabled()) {
    return;
  }
  process.once("exit", () => {
    if (staged) {
      rmSync(staged, { force: true });
    }
  });
  await mkdir(stateDir, { recursive: true });
  await resumeDaemonUpdate(daemon());
  await checkDaemonUpdate(origin, true);
  const timer = setInterval(() => {
    void checkDaemonUpdate(origin).catch((error: unknown) =>
      console.error("daemon_update_failed", error)
    );
  }, 60_000);
  timer.unref();
}

export async function daemonUpdateStatus() {
  const daemonSha256 =
    daemon() && existsSync(daemon()) ? sha(await readFile(daemon())) : null;
  const lastUpdateCheck: unknown = existsSync(resultPath)
    ? JSON.parse(await readFile(resultPath, "utf-8"))
    : null;
  return {
    daemonSha256,
    protocolVersion: helperProtocolVersion,
    lastUpdateCheck,
    updateStaged: staged !== undefined,
  };
}
