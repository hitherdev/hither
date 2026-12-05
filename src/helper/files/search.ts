import { basename } from "node:path";
import { setImmediate } from "node:timers/promises";

import type { AccessPolicy } from "../../shared/protocol";
import { checkReadableContent } from "../policy";
import { pathOf, stringOf } from "../state";
import { open } from "./access";
import { isBinary } from "./binary";
import type { Completeness } from "./completeness";
import { walk, recordSkip, skipReason } from "./walk";
import type { Entry } from "./walk";

interface Match {
  path: string;
  line?: number;
  text: string;
}
export async function searchFiles(
  args: Record<string, unknown>,
  policy?: AccessPolicy
) {
  const query = stringOf(args.query, "query");
  const queryBytes = Buffer.from(query, "utf-8");
  let yieldedAt = performance.now();
  const matches: Match[] = [];
  const mode = args.mode ?? "content";
  const coverage = await walk(
    pathOf(args.path),
    { ...args, depth: args.depth ?? 20, search: true, timeoutMs: 8000 },
    policy,
    async (entry, c) => {
      if (performance.now() - yieldedAt >= 20) {
        await setImmediate();
        yieldedAt = performance.now();
      }
      if (mode === "names") {
        if (basename(entry.path).includes(query)) {
          matches.push({ path: entry.path, text: basename(entry.path) });
          return true;
        }
        return false;
      }
      if (entry.directory) {
        return false;
      }
      const data = await readSearchFile(
        entry,
        c,
        Number(args.maxBytes ?? 16_000_000)
      );
      if (!data) {
        return false;
      }
      const first = matchingLine(data, queryBytes);
      if (first !== null) {
        matches.push({ path: entry.path, ...first });
      }
      return first !== null;
    }
  );
  return { ...coverage, matches, engine: "node" as const };
}
async function readSearchFile(
  entry: Entry,
  c: Completeness,
  maxBytes: number
): Promise<Buffer | null> {
  try {
    await checkReadableContent(entry.path);
    const handle = await open(entry.path, "r");
    try {
      const { size } = await handle.stat();
      const bound = Math.min(1_000_000, maxBytes - c.scannedBytes);
      if (size > bound) {
        recordSkip(c, entry.path, "file_exceeds_byte_budget");
        return null;
      }
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await handle.read(bytes, 0, size, 0);
      c.scannedBytes += bytesRead;
      if (isBinary(bytes.subarray(0, bytesRead))) {
        recordSkip(c, entry.path, "binary");
        return null;
      }
      return bytes.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    recordSkip(c, entry.path, skipReason(error));
    return null;
  }
}
function matchingLine(
  data: Buffer,
  query: Buffer
): { line: number; text: string } | null {
  const hit = data.indexOf(query);
  if (hit === -1) {
    return null;
  }
  let line = 1;
  let start = 0;
  for (
    let newline = data.indexOf(10);
    newline >= 0 && newline < hit;
    newline = data.indexOf(10, newline + 1)
  ) {
    line++;
    start = newline + 1;
  }
  const newline = data.indexOf(10, hit);
  const end = newline === -1 ? data.length : newline;
  return {
    line,
    text: data.subarray(start, end).toString("utf-8").slice(0, 1000),
  };
}
