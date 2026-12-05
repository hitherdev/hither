import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

// Chromium's pipe transport stays inside the helper. No debugging TCP port is opened.
export class CookieBrowser {
  private sequence = 0;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly input: Writable;
  readonly exited: Promise<void>;
  private closed = false;
  readonly child: ChildProcess;

  constructor(child: ChildProcess) {
    this.child = child;
    this.input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    output.on("data", (data: Buffer) => {
      this.receive(data);
    });
    this.input.on("error", () => {
      this.fail();
    });
    child.once("error", () => {
      this.fail();
    });
    this.exited = new Promise((resolve) =>
      child.once("close", () => {
        this.fail();
        resolve();
      })
    );
  }

  private receive(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);
    let end: number;
    while ((end = this.buffer.indexOf(0)) >= 0) {
      const packet = this.buffer.subarray(0, end);
      this.buffer = this.buffer.subarray(end + 1);
      const message = JSON.parse(packet.toString()) as {
        id?: number;
        result?: unknown;
        error?: unknown;
      };
      if (message.id === undefined) {
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) {
        continue;
      }
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error("browser_cookie_rejected"));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  async request(method: string, params: unknown = {}): Promise<unknown> {
    if (this.closed) {
      return await Promise.reject(new Error("browser_import_disconnected"));
    }
    const id = ++this.sequence;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("browser_import_timeout"));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.input.write(`${JSON.stringify({ id, method, params })}\0`);
    });
  }

  private fail(): void {
    this.closed = true;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("browser_import_disconnected"));
    }
    this.pending.clear();
  }

  async close(): Promise<void> {
    const timer = setTimeout(() => this.child.kill(), 5000);
    const force = setTimeout(() => this.child.kill("SIGKILL"), 10_000);
    try {
      if (!this.closed) {
        await this.request("Browser.close");
      }
    } catch {
      /* Browser.close may disconnect before replying. */
    }
    try {
      await this.exited;
    } finally {
      clearTimeout(timer);
      clearTimeout(force);
    }
  }
}

export async function openCookieBrowser(
  executable: string,
  directory: string,
  extraArgs: string[] = []
): Promise<CookieBrowser> {
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${directory}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--restore-last-session",
      ...extraArgs,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );
  const browser = new CookieBrowser(child);
  try {
    await browser.request("Browser.getVersion");
    return browser;
  } catch (error) {
    await browser.close();
    throw error;
  }
}
