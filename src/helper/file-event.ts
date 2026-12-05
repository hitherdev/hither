import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

export function watchFileChanges(
  path: string,
  changed: () => void,
  failed: (error: Error) => void
): () => void {
  const name = basename(path);
  const watcher = watch(dirname(path), (_event, filename) => {
    if (filename === null || filename === name) {
      changed();
    }
  });
  watcher.on("error", failed);
  return () => watcher.close();
}

/** Watch before reading so a fast startup cannot race the subscription. */
export async function waitForFile(
  path: string,
  accepts: (value: unknown) => boolean,
  timeoutMs: number
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let checking = false;
    let changed = false;
    const finish = (error?: Error) => {
      clearTimeout(timer);
      stopWatching();
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const check = async () => {
      if (checking) {
        changed = true;
        return;
      }
      checking = true;
      try {
        const value: unknown = JSON.parse(await readFile(path, "utf-8"));
        if (accepts(value)) {
          finish();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      } finally {
        checking = false;
      }
      if (changed) {
        changed = false;
        await check();
      }
    };
    const stopWatching = watchFileChanges(
      path,
      () => {
        void check().catch((error: unknown) =>
          finish(error instanceof Error ? error : new Error(String(error)))
        );
      },
      finish
    );
    const timer = setTimeout(
      () => finish(new Error("helper_start_timeout")),
      timeoutMs
    );
    void check().catch((error: unknown) =>
      finish(error instanceof Error ? error : new Error(String(error)))
    );
  });
}
