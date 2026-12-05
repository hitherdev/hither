import { AsyncLocalStorage } from "node:async_hooks";
import { watch } from "node:fs";
import type { PathLike } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, relative, sep } from "node:path";

import type { OperationProgress } from "../../shared/protocol";
import { pathOf, stateDir } from "../state";

interface Context {
  report: (progress: OperationProgress) => void;
  waiting: Set<string>;
}
const context = new AsyncLocalStorage<Context>();
export async function withFileProgress<T>(
  report: Context["report"],
  action: () => Promise<T>
): Promise<T> {
  return await context.run({ report, waiting: new Set() }, action);
}
function inside(path: string, root: string): boolean {
  const tail = relative(root, path);
  return (
    tail === "" ||
    (!tail.startsWith(`..${sep}`) && tail !== ".." && !tail.startsWith(sep))
  );
}
function protectedPath(path: string): boolean {
  if (platform() !== "darwin") {
    return false;
  }
  return (
    [
      "Desktop",
      "Documents",
      "Downloads",
      "Library/Mobile Documents",
      "Library/CloudStorage",
    ].some((folder) => inside(path, join(homedir(), folder))) ||
    inside(path, "/Volumes") ||
    inside(path, "/Network")
  );
}
function testGate(path: string): string | undefined {
  if (
    !process.env.HITHER_STATE_DIR ||
    process.env.HITHER_TEST_FILE_ACCESS !== "1"
  ) {
    return;
  }
  if (
    ["protected-paths", "slow-paths"].some((root) =>
      inside(path, `${stateDir}-${root}`)
    )
  ) {
    return `${path}.blocked`;
  }
}
async function waitForGate(gate: string): Promise<void> {
  const watcher = watch(join(gate, ".."));
  try {
    for (;;) {
      const changed = new Promise<void>((done, fail) => {
        watcher.once("change", done);
        watcher.once("error", fail);
      });
      try {
        await fs.access(gate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return;
        }
        throw error;
      }
      await changed;
      watcher.removeAllListeners();
    }
  } finally {
    watcher.close();
  }
}
function reportProtectedWait(current: Context, path: string, test: boolean) {
  const simulated = test && inside(path, `${stateDir}-protected-paths`);
  if (!simulated && !protectedPath(path)) {
    return;
  }
  return setTimeout(() => {
    current.waiting.add(path);
    current.report({
      status: "waiting_on_person",
      reason: "macos_protected_path_heuristic",
      path,
    });
  }, 2000);
}

async function observe<T>(
  path: PathLike | fs.FileHandle,
  action: () => Promise<T>
): Promise<T> {
  const current = context.getStore();
  if (!current || typeof path !== "string") {
    return await action();
  }
  const absolute = pathOf(path);
  const gate = testGate(absolute);
  if (!gate && !protectedPath(absolute)) {
    return await action();
  }
  const timer = reportProtectedWait(current, absolute, Boolean(gate));
  try {
    if (gate) {
      await waitForGate(gate);
    }
    return await action();
  } finally {
    clearTimeout(timer);
    if (current.waiting.delete(absolute)) {
      const waitingPath = current.waiting.values().next().value;
      current.report(
        waitingPath
          ? {
              status: "waiting_on_person",
              reason: "macos_protected_path_heuristic",
              path: waitingPath,
            }
          : { status: "running" }
      );
    }
  }
}

// Preserve Node's overloads at this filesystem boundary.
export const open: typeof fs.open = async (...args) =>
  await observe(args[0], async () => await fs.open(...args));
export const stat: typeof fs.stat = (async (
  ...args: Parameters<typeof fs.stat>
) =>
  await observe(args[0], async () => await fs.stat(...args))) as typeof fs.stat;
export const realpath: typeof fs.realpath = (async (
  ...args: Parameters<typeof fs.realpath>
) =>
  await observe(
    args[0],
    async () => await fs.realpath(...args)
  )) as typeof fs.realpath;
export const readFile: typeof fs.readFile = (async (
  ...args: Parameters<typeof fs.readFile>
) => {
  const [path, options] = args;
  if (typeof path !== "string") {
    return await fs.readFile(...args);
  }
  const flags =
    typeof options === "object" && options ? options.flag : undefined;
  const handle = await open(path, flags ?? "r");
  try {
    return await handle.readFile(options);
  } finally {
    await handle.close();
  }
}) as typeof fs.readFile;
export const writeFile: typeof fs.writeFile = async (...args) => {
  const [path, data, options] = args;
  if (typeof path !== "string") {
    return await fs.writeFile(...args);
  }
  const settings = typeof options === "object" && options ? options : {};
  const handle = await open(path, settings.flag ?? "w", settings.mode);
  try {
    await handle.writeFile(data, options);
  } finally {
    await handle.close();
  }
};

export const opendir: typeof fs.opendir = async (...args) =>
  await observe(args[0], async () => await fs.opendir(...args));
export const mkdir: typeof fs.mkdir = (async (
  ...args: Parameters<typeof fs.mkdir>
) => await fs.mkdir(...args)) as typeof fs.mkdir;

export { observe as observeFileAccess };
