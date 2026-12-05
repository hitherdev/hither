import { matchesGlob, relative, sep } from "node:path";

import type { AccessPolicy } from "../../shared/protocol";
import { pathOf } from "../state";
import { stat } from "./access";
import { walk } from "./walk";
import type { Entry } from "./walk";

export async function fileStat(args: Record<string, unknown>) {
  const info = await stat(pathOf(args.path));
  return {
    size: info.size,
    directory: info.isDirectory(),
    modifiedAt: info.mtimeMs,
    status: "complete",
    skipped: [],
    scannedBytes: 0,
  };
}
export async function listDirectory(
  args: Record<string, unknown>,
  policy?: AccessPolicy
) {
  const root = pathOf(args.path);
  const glob = typeof args.glob === "string" ? args.glob : undefined;
  const entries: Entry[] = [];
  // Only matching entries count as results, so `limit` and the cursor page
  // through matches rather than through every entry walked.
  const coverage = await walk(
    root,
    { ...args, depth: args.depth ?? globDepth(glob) },
    policy,
    async (entry) => {
      const path = relative(root, entry.path).split(sep).join("/");
      if (glob && !matchesGlob(path, glob)) {
        return false;
      }
      entries.push(entry);
      return true;
    }
  );
  return { ...coverage, entries };
}
/** The folder depth a glob can reach, so `src/*.ts` looks inside `src`. */
function globDepth(glob: string | undefined): number | undefined {
  if (!glob) {
    return undefined;
  }
  if (glob.includes("**")) {
    return 20;
  }
  return Math.min(20, glob.split("/").filter(Boolean).length);
}
