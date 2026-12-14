import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { replaceBundle } from "./mac-update-apply";

const execute = promisify(execFile);

// Finder installs run in place. For a temporary download or mounted volume,
// stage the bundle that was opened, never run an unknown previous executable.
export async function serviceBundle(root: string, home: string, state: string) {
  const parent = dirname(root);
  if (
    parent === "/Applications" ||
    parent === join(await realpath(home), "Applications")
  ) {
    return root;
  }
  const destination = join(state, "app/Hither.app");
  const current = await realpath(destination).catch(() => null);
  if (current && (await realpath(root)) === current) {
    return root;
  }
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(dirname(destination), ".install-"));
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
