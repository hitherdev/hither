import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { z } from "zod";

const STDERR_BUFFER_BYTES = 4096;
const STDERR_LOG_BYTES = 1024;
// Strip CSI/OSC ANSI escape sequences from child stderr before logging.
const ANSI_PATTERN = new RegExp(
  `${String.fromCodePoint(0x1b)}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^\\u0007]*(?:\\u0007|${String.fromCodePoint(0x1b)}\\\\))`,
  "g"
);

export function sanitizeStderr(
  raw: string,
  maxBytes = STDERR_LOG_BYTES
): string {
  const cleaned = raw
    .replaceAll(ANSI_PATTERN, "")
    .replaceAll(/https?:\/\/[^\s"'<>]+/g, (url) => {
      const queryIndex = url.indexOf("?");
      return queryIndex === -1 ? url : `${url.slice(0, queryIndex)}?[redacted]`;
    })
    .trim();
  if (Buffer.byteLength(cleaned) <= maxBytes) {
    return cleaned;
  }
  return Buffer.from(cleaned, "utf-8").subarray(-maxBytes).toString("utf-8");
}

export class StderrRing {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxBytes: number;

  constructor(maxBytes = STDERR_BUFFER_BYTES) {
    this.maxBytes = maxBytes;
  }

  append(chunk: Buffer | string): void {
    const incoming =
      typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk;
    if (incoming.length === 0) {
      return;
    }
    const tail = incoming.subarray(-this.maxBytes);
    const keep = Math.min(this.buffer.length, this.maxBytes - tail.length);
    this.buffer = Buffer.concat([
      this.buffer.subarray(this.buffer.length - keep),
      tail,
    ]);
  }

  tail(maxBytes = STDERR_LOG_BYTES): string {
    if (this.buffer.length === 0) {
      return "";
    }
    return sanitizeStderr(this.buffer.toString("utf-8"), maxBytes);
  }
}

export interface BundledCommand {
  executable: string;
  args: string[];
  /** Variables added for this child only. */
  env?: Record<string, string>;
  /** Runs once after this server process exits, however it stopped. */
  stopped?: () => Promise<void>;
}

export class BundledMcp {
  private readonly command: () => Promise<BundledCommand>;
  private readonly prefix: string;
  private readonly launch: typeof spawn;
  private readonly timeoutMs: number;
  private readonly idleMs: number;
  private readonly onStderr: (tail: string) => void;
  constructor(
    command: () => Promise<BundledCommand>,
    prefix: string,
    launch: typeof spawn = spawn,
    timeoutMs = 45_000,
    idleMs = 10 * 60_000,
    onStderr: (tail: string) => void = (tail) => {
      console.error(`${prefix}_stderr`, tail);
    }
  ) {
    this.command = command;
    this.prefix = prefix;
    this.launch = launch;
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.onStderr = onStderr;
  }
  private process: ReturnType<typeof spawn> | null = null;
  private starting: Promise<void> | null = null;
  /** Counts stops, so a request waiting on startup can tell one happened. */
  private stops = 0;
  private halting: Promise<void> | undefined;
  private sequence = 0;
  private stderr = new StderrRing();
  private stderrReported = false;
  // Children Hither stopped on purpose; their exit is not a failure to report.
  private readonly stopping = new WeakSet<ReturnType<typeof spawn>>();
  private readonly waiting = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private reportStderr(): void {
    if (this.stderrReported) {
      return;
    }
    const tail = this.stderr.tail();
    if (!tail) {
      return;
    }
    this.stderrReported = true;
    this.onStderr(tail);
  }

  /**
   * Starts the server if needed, then sends. A stop that begins while this
   * request waits for startup wins: the request fails before anything is
   * written, so a person's Stop never lets a queued action through.
   */
  private async request(
    method: string,
    params: unknown,
    admit?: () => void
  ): Promise<unknown> {
    const { stops } = this;
    await this.halting;
    if (!this.process && !this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    if (this.starting) {
      await this.starting;
    }
    if (this.stops !== stops) {
      throw new Error(`${this.prefix}_stopped`);
    }
    return await this.send(method, params, admit);
  }

  /** `admit` runs synchronously just before the write; throwing sends nothing. */
  private async send(
    method: string,
    params: unknown,
    admit?: () => void
  ): Promise<unknown> {
    const child = this.process;
    if (!child) {
      throw new Error(`${this.prefix}_disconnected`);
    }
    admit?.();
    const id = ++this.sequence;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    const response = new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.waiting.delete(id);
        this.reportStderr();
        reject(new Error(`${this.prefix}_timeout`));
      }, this.timeoutMs);
      this.waiting.set(id, { resolve, reject, timeout });
    });
    child.stdin?.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
    );
    try {
      return await response;
    } finally {
      if (this.process && this.waiting.size === 0) {
        if (this.idleTimer) {
          clearTimeout(this.idleTimer);
        }
        this.idleTimer = setTimeout(() => {
          this.shutdown(this.process);
        }, this.idleMs);
        this.idleTimer.unref();
      }
    }
  }

  private async start(): Promise<void> {
    const command = await this.command();
    const child = this.launch(command.executable, command.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...command.env },
    });
    this.process = child;
    this.stderr = new StderrRing();
    this.stderrReported = false;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (message.id === undefined) {
          return;
        }
        const pending = this.waiting.get(message.id);
        if (!pending) {
          return;
        }
        clearTimeout(pending.timeout);
        this.waiting.delete(message.id);
        if (message.error) {
          pending.reject(
            new Error(message.error.message ?? `${this.prefix}_error`)
          );
        } else {
          pending.resolve(message.result);
        }
      } catch {
        // Ignore non-protocol output from a child tool.
      }
    });
    let ended = false;
    const ending = () => {
      if (ended || !command.stopped) {
        return;
      }
      ended = true;
      void command.stopped().catch((error: unknown) => {
        console.error(`${this.prefix}_cleanup_failed`, error);
      });
    };
    child.once("exit", () => {
      if (this.process === child) {
        if (!this.stopping.has(child)) {
          this.reportStderr();
        }
        this.disconnected(new Error(`${this.prefix}_disconnected`));
      }
      ending();
    });
    child.once("error", (error) => {
      if (this.process === child) {
        this.reportStderr();
        this.disconnected(error);
      }
      ending();
    });
    child.stdin.on("error", (error) => {
      if (this.process === child) {
        this.disconnected(error);
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      this.stderr.append(chunk);
    });
    try {
      await this.send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "hither", version: "0.1.0" },
      });
    } catch (error) {
      this.reportStderr();
      child.kill();
      this.disconnected(
        error instanceof Error
          ? error
          : new Error(`${this.prefix}_start_failed`)
      );
      throw error;
    }
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      })}\n`
    );
  }

  /** Stops the server and waits for it to exit, e.g. before its profile changes. */
  async stop(): Promise<void> {
    this.stops++;
    const halting = this.halt();
    this.halting = halting;
    try {
      await halting;
    } finally {
      if (this.halting === halting) {
        this.halting = undefined;
      }
    }
  }

  private async halt(): Promise<void> {
    // A failed start leaves no process to stop; its caller already has the error.
    await this.starting?.catch(() => null);
    const child = this.process;
    if (!child) {
      return;
    }
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      this.shutdown(child);
    });
  }

  private shutdown(child: ReturnType<typeof spawn> | null): void {
    if (!child) {
      return;
    }
    this.stopping.add(child);
    child.kill();
  }

  private disconnected(error: Error): void {
    const child = this.process;
    this.process = null;
    child?.kill();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = null;
    for (const pending of this.waiting.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.waiting.clear();
  }

  /** `admit` rechecks authority immediately before a tool call is dispatched. */
  async call(
    name: string,
    args: unknown,
    admit?: () => void
  ): Promise<unknown> {
    if (name === "tools/list" || name === "tools/describe") {
      const { tools } = z
        .object({
          tools: z.array(
            z.object({
              name: z.string(),
              description: z.string().optional(),
              inputSchema: z
                .object({ required: z.array(z.string()).optional() })
                .loose(),
            })
          ),
        })
        .parse(await this.request("tools/list", {}, admit));
      if (name === "tools/describe") {
        const input = z.object({ name: z.string() }).parse(args);
        const tool = tools.find((item) => item.name === input.name);
        if (!tool) {
          throw new Error(`${this.prefix}_tool_not_found`);
        }
        return tool;
      }
      return {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description?.split(/(?<=[.!?])\s/)[0],
          required: tool.inputSchema.required ?? [],
        })),
      };
    }
    return await this.request(
      "tools/call",
      { name, arguments: args ?? {} },
      admit
    );
  }
}
