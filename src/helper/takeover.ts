import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { newerRelease } from "../shared/release";
import {
  HelperStoppedError,
  contactHelper,
  helperRunning,
} from "./local-control";
import { bundleVersion, macBundleRoot, releaseInfo } from "./release";
import { macServiceBundle, serviceInstall, stopMacUpdater } from "./service";
import { stateDir } from "./state";

async function until(check: () => Promise<boolean>, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) {
      return true;
    }
    await delay(100);
  }
  return await check();
}

const stopped = async () => !helperRunning();

async function runningStatus() {
  try {
    return await contactHelper("status", {});
  } catch {
    return null;
  }
}

/** Whether the running helper is older than this one, or can't say. */
export async function runningHelperOutdated(): Promise<boolean> {
  const mine = releaseInfo()?.version;
  if (!mine || !helperRunning()) {
    return false;
  }
  try {
    const { appVersion } = await contactHelper("status", {});
    return appVersion === null || newerRelease(mine, appVersion);
  } catch (error) {
    // Starting or stopping right now is not a sign of age.
    return !(error instanceof HelperStoppedError);
  }
}

/**
 * Ends whichever helper holds this state directory, also one no service
 * manages: while it lives, its replacement cannot start.
 */
async function retireRunningHelper(): Promise<void> {
  if (!helperRunning()) {
    return;
  }
  const pid = (await runningStatus())?.pid ?? null;
  await contactHelper("helper.quit", {}).catch(() => {
    /* It may exit before it answers; the wait below decides. */
  });
  if (await until(stopped, 10_000)) {
    return;
  }
  if (pid !== null) {
    process.kill(pid);
    await until(stopped, 5000);
  }
}

/** A chosen install outranks an automatic update that was still settling. */
async function dropUnfinishedUpdate(folders: string[]): Promise<void> {
  for (const name of ["update-pending.json", "update-expect.json"]) {
    await rm(join(stateDir, name), { force: true });
  }
  if (process.platform !== "darwin") {
    return;
  }
  await stopMacUpdater();
  for (const folder of new Set(folders)) {
    const names = await readdir(folder).catch(() => []);
    for (const name of names) {
      if (name.startsWith(".hither-update-")) {
        await rm(join(folder, name), { recursive: true, force: true });
      }
    }
  }
}

/** Removes a replaced bundle, only from the folders Hither itself fills. */
async function removeReplacedBundle(bundle: string): Promise<void> {
  const owned = [join(homedir(), ".local/share/hither"), join(stateDir, "app")];
  if (owned.some((folder) => bundle.startsWith(`${folder}/`))) {
    await rm(bundle, { recursive: true, force: true });
  }
}

async function confirmRunning(version: string | null): Promise<void> {
  const running = await until(async () => {
    const status = await runningStatus();
    return status !== null && status.appVersion === version;
  }, 30_000);
  if (!running) {
    throw new Error(
      `Hither ${version ?? ""} was installed but did not start. Run hither doctor, or see ${join(stateDir, "daemon-error.log")}.`
    );
  }
}

/**
 * Makes this release the one that runs: ends the previous helper, points the
 * service here, and returns only once this version answers.
 */
export async function takeOver(macBundle?: string): Promise<void> {
  const bundle = macBundle ?? macBundleRoot();
  const previous = await macServiceBundle();
  await retireRunningHelper();
  await dropUnfinishedUpdate(
    [bundle, previous].filter((path) => path !== null).map(dirname)
  );
  await serviceInstall(
    bundle ? join(bundle, "Contents/MacOS/Hither") : undefined
  );
  // Opening an old download starts the newer app already installed.
  await confirmRunning(
    bundle ? bundleVersion(bundle) : (releaseInfo()?.version ?? null)
  );
  if (previous && previous !== bundle) {
    await removeReplacedBundle(previous);
  }
}
