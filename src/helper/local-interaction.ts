import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { stateDir } from "./state";

// One local consent prompt at a time, across helper processes (the lock
// directory) and within this one (the queue), so prompts never stack.
const lock = join(stateDir, "interaction.lock");
let queue: Promise<void> = Promise.resolve();

export async function interactionBusy(): Promise<boolean> {
  try {
    const pid = Number(await readFile(join(lock, "pid"), "utf-8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      return true;
    }
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") {
      return false;
    }
    if (code === "ESRCH") {
      await rm(lock, { recursive: true, force: true });
      return false;
    }
    return true;
  }
}

/**
 * Waits for this process's earlier prompt, then takes the lock. Throws EEXIST
 * while another process holds it.
 */
export async function claimInteraction(): Promise<() => Promise<void>> {
  const previous = queue;
  let free!: () => void;
  queue = new Promise((resolve) => {
    free = resolve;
  });
  await previous;
  try {
    await takeLock();
  } catch (error) {
    free();
    throw error;
  }
  let released = false;
  return async () => {
    if (released) {
      return;
    }
    released = true;
    try {
      await rm(lock, { recursive: true, force: true });
    } finally {
      free();
    }
  };
}

export async function withInteraction<T>(action: () => Promise<T>): Promise<T> {
  const release = await claimInteraction();
  try {
    return await action();
  } finally {
    await release();
  }
}

async function takeLock(): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await interactionBusy();
  await mkdir(lock, { mode: 0o700 });
  try {
    await writeFile(join(lock, "pid"), String(process.pid), { mode: 0o600 });
  } catch (error) {
    await rm(lock, { recursive: true, force: true });
    throw error;
  }
}
