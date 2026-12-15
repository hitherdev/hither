import { join, basename } from "node:path";

import type { AccessPolicy } from "../../shared/protocol";
import { checkFilePath } from "../policy";
import { stat, opendir } from "./access";
import { decodeCursor, encodeCursor } from "./completeness";
import type { Completeness } from "./completeness";

interface Frame {
  path: string;
  index: number;
  depth: number;
}
export interface Entry {
  path: string;
  directory: boolean;
}
export type Visitor = (
  entry: Entry,
  coverage: Completeness
) => Promise<boolean>;
function frames(root: string, cursor: unknown): Frame[] {
  if (!cursor) {
    return [{ path: root, index: 0, depth: 0 }];
  }
  const { stack } = decodeCursor(cursor);
  if (!Array.isArray(stack) || !stack.length || stack.length > 21) {
    throw new Error("invalid_cursor");
  }
  let parent = root;
  return stack.map((frame: unknown, depth: number) => {
    if (!Array.isArray(frame) || frame.length !== 2) {
      throw new Error("invalid_cursor");
    }
    const [nameValue, index] = frame as unknown[];
    const name = cursorName(nameValue, depth);
    if (!Number.isSafeInteger(index) || Number(index) < 0) {
      throw new Error("invalid_cursor");
    }
    const path = join(parent, name);
    parent = path;
    return { path, index: Number(index), depth };
  });
}
function cursorName(value: unknown, depth: number): string {
  if (typeof value !== "string" || value.length > 4096) {
    throw new Error("invalid_cursor");
  }
  if (depth === 0 && value !== "") {
    throw new Error("invalid_cursor");
  }
  if (
    depth > 0 &&
    (!value || value === "." || value === ".." || basename(value) !== value)
  ) {
    throw new Error("invalid_cursor");
  }
  return value;
}
export async function walk(
  root: string,
  args: Record<string, unknown>,
  policy: AccessPolicy | undefined,
  visit: Visitor
): Promise<Completeness> {
  return await new DirectoryWalk(root, args, policy, visit).run();
}
class DirectoryWalk {
  private readonly stack: Frame[];
  private readonly coverage: Completeness = {
    status: "complete",
    skipped: [],
    scannedBytes: 0,
  };
  private readonly until: number;
  private visited = 0;
  private results = 0;
  private resultBytes = 0;
  private readonly args: Record<string, unknown>;
  private readonly policy: AccessPolicy | undefined;
  private readonly visit: Visitor;
  constructor(
    root: string,
    args: Record<string, unknown>,
    policy: AccessPolicy | undefined,
    visit: Visitor
  ) {
    this.args = args;
    this.policy = policy;
    this.visit = visit;
    this.stack = frames(root, args.cursor);
    this.until = Date.now() + Number(args.timeoutMs ?? 3000);
  }
  private limitStatus(): Completeness["status"] | null {
    if (Date.now() >= this.until) {
      return "timed_out";
    }
    if (
      this.resultBytes >= 990_000 ||
      (this.visited >= 10_000 && this.args.search !== true) ||
      this.coverage.scannedBytes >= Number(this.args.maxBytes ?? 16_000_000)
    ) {
      return "truncated";
    }
    // A full final page has no continuation.
    if (this.stack.length && this.results >= Number(this.args.limit ?? 1000)) {
      return "partial";
    }
    return null;
  }
  async run(): Promise<Completeness> {
    while (this.stack.length && !this.limitStatus()) {
      const frame = this.stack.at(-1)!;
      try {
        if (await this.scanFrame(frame)) {
          this.stack.pop();
        }
      } catch (error) {
        recordSkip(this.coverage, frame.path, skipReason(error));
        this.stack.pop();
      }
    }
    this.coverage.status =
      this.limitStatus() ??
      (this.coverage.skipped.length ? "partial" : "complete");
    if (this.stack.length) {
      this.coverage.cursor = encodeCursor({
        stack: this.stack.map((f, i) => [i ? basename(f.path) : "", f.index]),
      });
    }
    return this.coverage;
  }
  private async scanFrame(frame: Frame): Promise<boolean> {
    await checkFilePath(this.policy, frame.path);
    const directory = await opendir(frame.path);
    let index = 0;
    for await (const item of directory) {
      if (this.limitStatus()) {
        return false;
      }
      if (index++ < frame.index) {
        continue;
      }
      frame.index = index;
      this.visited++;
      const path = join(frame.path, item.name);
      const entry = await allowedEntry(
        path,
        item.isSymbolicLink(),
        this.coverage,
        this.policy
      );
      if (entry && (await this.visit(entry, this.coverage))) {
        this.results++;
        this.resultBytes += Buffer.byteLength(entry.path) + 1200;
      }
      if (this.descend(frame, entry)) {
        return false;
      }
    }
    return true;
  }
  private descend(frame: Frame, entry: Entry | null): boolean {
    if (!entry?.directory) {
      return false;
    }
    if (frame.depth + 1 >= Number(this.args.depth ?? 1)) {
      return false;
    }
    this.stack.push({ path: entry.path, index: 0, depth: frame.depth + 1 });
    return true;
  }
}
export function recordSkip(
  coverage: Completeness,
  path: string,
  reason: string
): void {
  if (coverage.skipped.length < 99) {
    coverage.skipped.push({ path, reason });
  } else if (coverage.skipped.length === 99) {
    coverage.skipped.push({ reason: "additional_skips_omitted" });
  }
}
async function allowedEntry(
  path: string,
  symlink: boolean,
  coverage: Completeness,
  policy?: AccessPolicy
): Promise<Entry | null> {
  try {
    await checkFilePath(policy, path, "entry");
    const info = await stat(path);
    if (symlink && info.isDirectory()) {
      recordSkip(coverage, path, "symlink_directory");
      return null;
    }
    if (!info.isFile() && !info.isDirectory()) {
      recordSkip(coverage, path, "special_file");
      return null;
    }
    return { path, directory: info.isDirectory() };
  } catch (error) {
    recordSkip(coverage, path, skipReason(error));
    return null;
  }
}

/** A skip records the error code, not the explanation after it. */
export function skipReason(error: unknown): string {
  return error instanceof Error
    ? (error.message.split(":", 1)[0] ?? "unreadable")
    : "unreadable";
}
