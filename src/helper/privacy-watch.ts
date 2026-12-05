import type { LocalOutput } from "./local-protocol";

type PrivacyRow = LocalOutput<"privacy.status">[number];
export type PrivacyPermission = PrivacyRow["permission"];
type PrivacyState = PrivacyRow["state"];

interface PrivacyTransition {
  permission: PrivacyPermission;
  title: string;
  from: PrivacyState | undefined;
  to: PrivacyState;
}

interface PrivacyWatchClock {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

interface PrivacyWatcherOptions {
  readStatus: () => Promise<PrivacyRow[]>;
  delaysMs?: readonly number[];
  maxDurationMs?: number;
  onChange?: (rows: PrivacyRow[], transitions: PrivacyTransition[]) => void;
  onGranted?: (row: PrivacyRow) => void;
  clock?: Partial<PrivacyWatchClock>;
}

const DEFAULT_DELAYS_MS = [3000, 5000, 10_000, 20_000, 40_000, 80_000, 120_000];

const defaultClock: PrivacyWatchClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export class PrivacyWatcher {
  private readonly readStatus: () => Promise<PrivacyRow[]>;
  private readonly delaysMs: readonly number[];
  private readonly maxDurationMs: number;
  private readonly onChange?: PrivacyWatcherOptions["onChange"];
  private readonly onGranted?: PrivacyWatcherOptions["onGranted"];
  private readonly clock: PrivacyWatchClock;

  private readonly previous = new Map<PrivacyPermission, PrivacyState>();
  private readonly watched = new Set<PrivacyPermission>();
  private timer: unknown;
  private attempt = 0;
  private deadline = 0;
  private inFlight: Promise<PrivacyRow[]> | undefined;

  constructor(options: PrivacyWatcherOptions) {
    this.readStatus = options.readStatus;
    this.delaysMs = options.delaysMs ?? DEFAULT_DELAYS_MS;
    this.maxDurationMs = options.maxDurationMs ?? 5 * 60_000;
    this.onChange = options.onChange;
    this.onGranted = options.onGranted;
    this.clock = { ...defaultClock, ...options.clock };
  }

  get active(): boolean {
    return this.watched.size > 0;
  }

  /** Poll with backoff until the permission is granted or the window closes. */
  watch(permission: PrivacyPermission): void {
    // macOS has no Full Disk Access query; its row only clears on the next copy attempt.
    if (permission === "full_disk_access") {
      return;
    }
    this.watched.add(permission);
    this.deadline = this.clock.now() + this.maxDurationMs;
    this.attempt = 0;
    this.schedule();
  }

  /** Seed known states so initial snapshots do not fire spurious transitions. */
  seed(rows: PrivacyRow[]): void {
    for (const row of rows) {
      this.previous.set(row.permission, row.state);
    }
  }

  /** Perform one coalesced permission check and notify listeners of any transition. */
  async checkNow(): Promise<PrivacyRow[]> {
    this.inFlight ??= this.poll().finally(() => {
      this.inFlight = undefined;
    });
    return await this.inFlight;
  }

  stop(): void {
    this.cancelTimer();
    this.watched.clear();
  }

  private schedule(): void {
    this.cancelTimer();
    const remaining = this.deadline - this.clock.now();
    if (!this.active || remaining <= 0) {
      this.stop();
      return;
    }
    const step =
      this.delaysMs[Math.min(this.attempt, this.delaysMs.length - 1)];
    this.attempt++;
    this.timer = this.clock.setTimeout(
      () => {
        this.timer = undefined;
        void this.checkNow()
          .finally(() => this.schedule())
          .catch((error: unknown) => {
            console.error("privacy_watch_failed", error);
          });
      },
      Math.min(step ?? remaining, remaining)
    );
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      this.clock.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async poll(): Promise<PrivacyRow[]> {
    const rows = await this.readStatus();
    const transitions = this.recordTransitions(rows);
    if (transitions.length > 0) {
      this.onChange?.(rows, transitions);
    }
    for (const row of rows) {
      if (row.state === "granted" && this.watched.delete(row.permission)) {
        this.onGranted?.(row);
      }
    }
    if (!this.active || this.clock.now() >= this.deadline) {
      this.stop();
    }
    return rows;
  }

  private recordTransitions(rows: PrivacyRow[]): PrivacyTransition[] {
    const transitions: PrivacyTransition[] = [];
    for (const row of rows) {
      const prior = this.previous.get(row.permission);
      this.previous.set(row.permission, row.state);
      if (prior !== undefined && prior !== row.state) {
        transitions.push({
          permission: row.permission,
          title: row.title,
          from: prior,
          to: row.state,
        });
      }
    }
    return transitions;
  }
}
