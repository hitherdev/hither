import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { waitForFile } from "./file-event";
import { stateDir } from "./state";

const execute = promisify(execFile);
const updatePlan = z.object({
  current: z.string(),
  staged: z.string(),
  backup: z.string(),
  service: z.string(),
  version: z.string(),
  nonce: z.string(),
  job: z.string(),
});
// Update swaps keep a backup for rollback. An install needs only atomic replacement.
const swapScript = `ObjC.import('Foundation');
function run(argv) {
  var error = Ref();
  var ok = $.NSFileManager.defaultManager.replaceItemAtURLWithItemAtURLBackupItemNameOptionsResultingItemURLError(
    $.NSURL.fileURLWithPath(argv[0]), $.NSURL.fileURLWithPath(argv[1]), argv[2], Number(argv[3]), Ref(), error);
  if (!ok) throw new Error(ObjC.unwrap(error[0].localizedDescription));
}`;
export async function replaceBundle(
  current: string,
  staged: string,
  backup?: string
): Promise<void> {
  await execute("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    swapScript,
    current,
    staged,
    backup ? basename(backup) : `${basename(dirname(staged))}-previous`,
    backup ? "2" : "0",
  ]);
}
async function stop(service: string): Promise<void> {
  await execute("/bin/launchctl", [
    "bootout",
    `gui/${process.getuid!()}`,
    service,
  ]);
}
async function start(service: string): Promise<void> {
  await execute("/bin/launchctl", [
    "bootstrap",
    `gui/${process.getuid!()}`,
    service,
  ]);
}
export async function applyMacUpdate(path: string): Promise<void> {
  if (!existsSync(path) && existsSync(`${path}.finished`)) {
    return;
  }
  const plan = updatePlan.parse(JSON.parse(await readFile(path, "utf-8")));
  const lock = join(stateDir, "interaction.lock");
  await mkdir(lock, { recursive: true, mode: 0o700 });
  await writeFile(join(lock, "pid"), String(process.pid), { mode: 0o600 });
  await writeFile(join(dirname(path), "started"), '"ready"', { mode: 0o600 });
  const intent = `${path}.replacing`;
  let finished = false;
  try {
    // RunAtLoad retries an interrupted updater. A durable intent plus the
    // Foundation backup lets it restore the prior bundle without reapplying.
    if (existsSync(intent)) {
      throw new Error("interrupted_update");
    }
    await writeFile(
      join(stateDir, "update-expect.json"),
      JSON.stringify({ version: plan.version, nonce: plan.nonce }),
      { mode: 0o600 }
    );
    await stop(plan.service);
    await writeFile(intent, "replacing", { mode: 0o600 });
    await replaceBundle(plan.current, plan.staged, plan.backup);
    await start(plan.service);
    await waitForFile(
      join(stateDir, "update-ready.json"),
      (value) => {
        const ready = z
          .object({ version: z.string(), nonce: z.string(), pid: z.number() })
          .safeParse(value);
        return (
          ready.success &&
          ready.data.version === plan.version &&
          ready.data.nonce === plan.nonce &&
          ready.data.pid !== process.pid
        );
      },
      30_000
    );
    await writeFile(
      join(stateDir, "update-result.json"),
      JSON.stringify({ version: plan.version, ok: true }),
      { mode: 0o600 }
    );
    finished = true;
  } catch (error) {
    try {
      await restorePreviousBundle(plan);
    } catch (restoreError) {
      console.error("update_restore_failed", restoreError);
      throw error;
    }
    await writeFile(
      join(stateDir, "update-result.json"),
      JSON.stringify({
        version: plan.version,
        ok: false,
        error: String(error),
      }),
      { mode: 0o600 }
    );
    finished = true;
    throw error;
  } finally {
    if (finished) {
      await rm(lock, { recursive: true, force: true });
      await rm(join(stateDir, "update-expect.json"), { force: true });
      await rename(path, `${path}.finished`);
    }
  }
}

async function restorePreviousBundle(plan: z.infer<typeof updatePlan>) {
  await stop(plan.service).catch(() => {
    /* It may already be stopped. */
  });
  if (existsSync(plan.backup)) {
    await replaceBundle(
      plan.current,
      plan.backup,
      join(dirname(plan.current), `Hither.failed-${plan.nonce}.app`)
    );
  }
  await start(plan.service);
}
