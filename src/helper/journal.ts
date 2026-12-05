import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, open } from "node:fs/promises";
import { join } from "node:path";

import { capOutput } from "../shared/cap-output";
import type { Resolution } from "../shared/operation-types";
import { allowsOperation } from "../shared/permissions";
import type { Permissions } from "../shared/permissions";
import type { OperationReply, HelperCall } from "../shared/protocol";

interface Entry {
  id: string;
  authority: string;
  operation: string;
  state: "received" | "refused_expired" | "running" | "finished" | "delivered";
  at: number;
  boot: string;
  queuedTerminal?: boolean;
  reply?: OperationReply;
  resultTruncated?: boolean;
}
interface Limits {
  count: number;
  bytes: number;
  ageMs: number;
  resultBytes: number;
}
const defaults: Limits = {
  count: 1024,
  bytes: 16_000_000,
  ageMs: 24 * 60 * 60_000,
  resultBytes: 64_000,
};
/** Owns persistence, pruning and duplicate admission under one serialized writer. */
export class ResultJournal {
  private readonly boot = randomUUID();
  private readonly entries = new Map<string, { entry: Entry; bytes: number }>();
  private ready: Promise<void> | undefined;
  private writer: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private readonly directory: string;
  private readonly limits: Limits;
  constructor(directory: string, limits: Limits = defaults) {
    this.directory = directory;
    this.limits = limits;
  }
  private file(id: string): string {
    return join(
      this.directory,
      `${createHash("sha256").update(id).digest("hex")}.json`
    );
  }
  private async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) {
        continue;
      }
      const file = join(this.directory, name);
      const contents = await readFile(file, "utf-8");
      const entry = JSON.parse(contents) as Entry;
      if (this.file(entry.id) !== file) {
        throw new Error("invalid_journal_entry");
      }
      this.entries.set(entry.id, { entry, bytes: Buffer.byteLength(contents) });
    }
    await this.prune();
    for (const { entry } of this.entries.values()) {
      if (
        entry.queuedTerminal &&
        ["received", "running"].includes(entry.state)
      ) {
        await this.save({
          ...entry,
          state: "finished",
          at: Date.now(),
          reply: {
            id: entry.id,
            ok: true,
            result: { status: "lost", exitCode: null, stdout: "", stderr: "" },
          },
        });
      }
    }
    await this.prune();
  }
  private async serialize<T>(action: () => Promise<T>): Promise<T> {
    if (this.queued >= 128) {
      return await Promise.reject(new Error("journal_busy"));
    }
    this.queued++;
    const next = this.writer.then(async () => {
      this.ready ??= this.initialize();
      await this.ready;
      return await action();
    });
    this.writer = next
      .catch(() => {})
      .finally(() => {
        this.queued--;
      });
    return await next;
  }
  async queuedReplies(): Promise<OperationReply[]> {
    return await this.serialize(async () => {
      await this.prune();
      return [...this.entries.values()].flatMap(({ entry }) =>
        entry.queuedTerminal && entry.state === "finished" && entry.reply
          ? [entry.reply]
          : []
      );
    });
  }
  async confirmDelivery(id: string): Promise<void> {
    await this.serialize(async () => {
      const current = this.entries.get(id)?.entry;
      if (current?.state === "finished") {
        await this.save({ ...current, state: "delivered" });
      }
    });
  }
  async cleanup(): Promise<void> {
    return await this.serialize(async () => await this.prune());
  }
  /**
   * Admits a mutating call. The deadline is checked here, after waiting for the
   * writer, so slow storage can never start work that has already expired.
   */
  async receive(call: HelperCall): Promise<"running" | "refused_expired"> {
    return await this.serialize(async () => {
      await this.prune();
      if (this.entries.has(call.id)) {
        throw new Error("duplicate_request_id");
      }
      const state = pastDeadline(call) ? "refused_expired" : "running";
      await this.save({
        id: call.id,
        authority: call.policy?.authority ?? "",
        operation: call.operation,
        queuedTerminal: call.queuedTerminal,
        state,
        at: Date.now(),
        boot: this.boot,
        ...(state === "refused_expired"
          ? { reply: { id: call.id, ok: false, error: "deadline_expired" } }
          : {}),
      });
      return state;
    });
  }
  async transition(
    id: string,
    state: Entry["state"],
    reply?: OperationReply
  ): Promise<void> {
    return await this.serialize(async () => {
      const current = this.entries.get(id);
      if (!current) {
        throw new Error("journal_entry_evicted");
      }
      const capped = capReply(
        reply,
        current.entry.queuedTerminal ? 1_500_000 : this.limits.resultBytes
      );
      await this.save({ ...current.entry, state, at: Date.now(), ...capped });
    });
  }
  async resolve(
    id: string,
    authority: string,
    permissions: Permissions,
    expectedOperation?: string
  ): Promise<Resolution> {
    return await this.serialize(async () => {
      await this.prune();
      const entry = this.entries.get(id)?.entry;
      if (
        !entry ||
        entry.authority !== authority ||
        (expectedOperation !== undefined &&
          entry.operation !== expectedOperation)
      ) {
        return { state: "unknown", reason: "not_found" };
      }
      if (!allowsOperation(permissions, entry.operation)) {
        return { state: "unknown", reason: "permission_removed" };
      }
      if (
        entry.boot !== this.boot &&
        ["received", "running"].includes(entry.state)
      ) {
        return {
          state: "unknown",
          reason: "helper_restarted",
          lastKnownState: entry.state,
        };
      }
      return {
        state: entry.state === "delivered" ? "finished" : entry.state,
        reply: entry.reply,
        resultTruncated: entry.resultTruncated,
      };
    });
  }
  private async save(entry: Entry): Promise<void> {
    const contents = JSON.stringify(entry);
    const file = this.file(entry.id);
    const handle = await open(`${file}.tmp`, "w", 0o600);
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(`${file}.tmp`, file);
    await syncDirectory(this.directory);
    this.entries.set(entry.id, { entry, bytes: Buffer.byteLength(contents) });
    await this.prune();
  }
  private async prune(): Promise<void> {
    const ordered = [...this.entries.values()].toSorted(
      (a, b) => a.entry.at - b.entry.at
    );
    let bytes = ordered.reduce((sum, item) => sum + item.bytes, 0);
    for (const item of ordered) {
      // A call still running in this boot outlives the age limit; one from an
      // earlier boot is dead and ages out like any other entry.
      const live =
        item.entry.boot === this.boot &&
        ["received", "running"].includes(item.entry.state);
      const expired = !live && Date.now() - item.entry.at >= this.limits.ageMs;
      const over =
        this.entries.size > this.limits.count || bytes > this.limits.bytes;
      if (!expired && !over) {
        continue;
      }
      if (!expired && !ResultJournal.evictable(item.entry)) {
        continue;
      }
      await rm(this.file(item.entry.id), { force: true });
      this.entries.delete(item.entry.id);
      bytes -= item.bytes;
    }
  }
  private static evictable(entry: Entry): boolean {
    return entry.state === "delivered" || entry.state === "refused_expired";
  }
}
export function pastDeadline(call: Pick<HelperCall, "deadline">): boolean {
  return call.deadline !== undefined && Date.now() >= call.deadline;
}
/** Make a rename durable across power loss. Windows cannot open directories. */
async function syncDirectory(directory: string): Promise<void> {
  let handle;
  try {
    handle = await open(directory, "r");
  } catch {
    return;
  }
  try {
    await handle.sync();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EINVAL" && code !== "EPERM" && code !== "EISDIR") {
      throw error;
    }
  } finally {
    await handle.close();
  }
}
function capReply(
  reply: OperationReply | undefined,
  limit: number
): { reply?: OperationReply; resultTruncated?: boolean } {
  if (!reply) {
    return {};
  }
  if (Buffer.byteLength(JSON.stringify(reply)) <= limit) {
    return { reply };
  }
  const trimmed = capOutput(reply, limit);
  if (Buffer.byteLength(JSON.stringify(trimmed)) <= limit) {
    return { reply: trimmed, resultTruncated: true };
  }
  return {
    reply: {
      id: reply.id,
      ok: reply.ok,
      error: reply.error?.slice(0, 2000),
      result: sessionHandle(reply.result),
    },
    resultTruncated: true,
  };
}

function sessionHandle(result: unknown): { sessionId: string } | undefined {
  if (
    result &&
    typeof result === "object" &&
    "sessionId" in result &&
    typeof result.sessionId === "string"
  ) {
    return { sessionId: result.sessionId };
  }
}
