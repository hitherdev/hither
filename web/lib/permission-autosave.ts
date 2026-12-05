export type AutosaveStatus =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved" }
  | { state: "error"; error: unknown };

/**
 * Saves a draft after a pause in edits, one request at a time. The server
 * refuses a save that races another (it compares the stored permissions), and
 * a late reply must never replace a newer edit on screen, so a reply is shown
 * only when no edit arrived after its request was sent.
 */
export class Autosave<T> {
  private draft: T;
  private revision = 0;
  private inFlight = false;
  private queued = false;
  private cancelled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly save: (value: T) => Promise<T>;
  private readonly show: (value: T, status: AutosaveStatus) => void;
  private readonly delayMs: number;

  constructor(
    initial: T,
    save: (value: T) => Promise<T>,
    show: (value: T, status: AutosaveStatus) => void,
    delayMs = 400
  ) {
    this.draft = initial;
    this.save = save;
    this.show = show;
    this.delayMs = delayMs;
  }

  change(next: T): void {
    this.draft = next;
    this.revision++;
    this.show(next, { state: "saving" });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush().catch((error: unknown) => {
        console.error("autosave_failed", error);
      });
    }, this.delayMs);
  }

  /** Drops any pending or queued saves and suppresses late UI callbacks. */
  cancel(): void {
    this.cancelled = true;
    this.queued = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async flush(): Promise<void> {
    if (this.cancelled) {
      return;
    }
    if (this.inFlight) {
      this.queued = true;
      return;
    }
    this.inFlight = true;
    try {
      do {
        this.queued = false;
        await this.saveLatest();
      } while (this.queued && !this.cancelled);
    } finally {
      this.inFlight = false;
    }
  }

  private async saveLatest(): Promise<void> {
    const sent = this.revision;
    let saved: T;
    try {
      saved = await this.save(this.draft);
    } catch (error) {
      if (!this.cancelled && sent === this.revision) {
        this.show(this.draft, { state: "error", error });
      }
      return;
    }
    // A newer edit owns the screen and will be saved next.
    if (!this.cancelled && sent === this.revision) {
      this.draft = saved;
      this.show(saved, { state: "saved" });
    }
  }
}
