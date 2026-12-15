import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { newerRelease } from "../shared/release";
import { replaceBundle } from "./mac-update-apply";
import { bundleVersion } from "./release";

const execute = promisify(execFile);

/** Where Hither.app belongs: Applications, or the person's own without admin rights. */
async function applicationsFolder(home: string, shared: string) {
  try {
    await access(shared, constants.W_OK);
    return shared;
  } catch {
    return join(home, "Applications");
  }
}

async function bundleDestination(home: string, state: string, shared: string) {
  return state === join(home, ".hither")
    ? join(await applicationsFolder(home, shared), "Hither.app")
    : join(state, "app/Hither.app");
}

/** An old download must not replace a newer app already installed. */
function newerInstalled(installed: string, opened: string) {
  const current = bundleVersion(installed);
  const incoming = bundleVersion(opened);
  return (
    current !== null && incoming !== null && newerRelease(current, incoming)
  );
}

/**
 * The bundle the service runs. An app opened from a disk image or Downloads
 * is first copied to Applications, where every way of installing puts it. A
 * helper with its own state directory keeps its copy there instead.
 */
export async function serviceBundle(
  root: string,
  home: string,
  state: string,
  shared = "/Applications"
) {
  const parent = dirname(root);
  if (
    parent === shared ||
    parent === join(await realpath(home), "Applications")
  ) {
    return root;
  }
  const destination = await bundleDestination(home, state, shared);
  const current = await realpath(destination).catch(() => null);
  if (current && (await realpath(root)) === current) {
    return root;
  }
  if (current && newerInstalled(current, root)) {
    return destination;
  }
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(dirname(destination), ".hither-install-"));
  try {
    const staged = join(work, "Hither.app");
    await execute("/usr/bin/ditto", [root, staged]);
    if (current) {
      await replaceBundle(destination, staged);
    } else {
      await rename(staged, destination);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return destination;
}
