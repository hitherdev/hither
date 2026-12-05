import { z } from "zod";

const started = z.object({
  ok: z.literal(true),
  data: z.object({ session_id: z.string().min(1) }),
});

/**
 * Owns the agent-desktop sessions that draw the agent's cursor, one per
 * desktop server. agent-desktop only draws the overlay inside a session, and
 * on macOS and Windows its renderer is a detached process that lives until
 * the session ends, so every session started here must be ended here.
 */
export class CursorOverlay {
  private readonly open = new Set<string>();
  private readonly run: (args: string[]) => Promise<string>;
  private readonly runNow: (args: string[]) => void;

  constructor(
    run: (args: string[]) => Promise<string>,
    runNow: (args: string[]) => void
  ) {
    this.run = run;
    this.runNow = runNow;
  }

  /** Returns the session to pass to `agent-desktop mcp`, or none when it can't start. */
  async start(): Promise<string | undefined> {
    try {
      const output = await this.run([
        "session",
        "start",
        "--no-trace",
        "--cursor",
        "--name",
        "hither",
      ]);
      const id = started.parse(JSON.parse(output)).data.session_id;
      this.open.add(id);
      return id;
    } catch (error) {
      // Desktop control works without the overlay, so a failed start only loses the cursor.
      console.error("desktop_cursor_overlay_unavailable", error);
      return undefined;
    }
  }

  async end(id: string): Promise<void> {
    if (!this.open.delete(id)) {
      return;
    }
    try {
      await this.run(["session", "end", id]);
    } catch (error) {
      console.error("desktop_cursor_overlay_end_failed", error);
    }
  }

  /** Ends every open session synchronously, for process exit. */
  endAllNow(): void {
    for (const id of this.open) {
      try {
        this.runNow(["session", "end", id]);
      } catch (error) {
        console.error("desktop_cursor_overlay_end_failed", error);
      }
    }
    this.open.clear();
  }
}
