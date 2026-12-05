import { networkInterfaces } from "node:os";

export type RecoveryReason = "wake" | "network_change" | "manual";

export interface WakeClock {
  now: () => number;
  setTimeout: (
    callback: () => void,
    ms: number
  ) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  setInterval: (
    callback: () => void,
    ms: number
  ) => ReturnType<typeof setInterval>;
  clearInterval: (handle: ReturnType<typeof setInterval>) => void;
}

export interface ReconnectControllerOptions {
  clock?: Partial<WakeClock>;
  readInterfaces?: () => ReturnType<typeof networkInterfaces>;
  tickMs?: number;
  driftThresholdMs?: number;
  debounceMs?: number;
  random?: () => number;
  /** Whether a socket is open now; triggers during a handshake are ignored. */
  isConnected?: () => boolean;
  onActiveTrigger?: (reason: RecoveryReason) => void;
}

export interface BackoffOutcome {
  woken: boolean;
  reason?: RecoveryReason;
}

const defaultClock: WakeClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle),
};

// Interfaces that come and go without changing the route to the Worker
// (AirDrop, container bridges) must not count as a network change.
const EPHEMERAL_INTERFACE = /^(?:awdl|llw|veth|docker|br-)/;

export function networkFingerprint(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()
): string {
  const entries: string[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list || EPHEMERAL_INTERFACE.test(name)) {
      continue;
    }
    for (const item of list) {
      if (
        !item.internal &&
        item.address &&
        !item.address.toLowerCase().startsWith("fe80:")
      ) {
        entries.push(`${name}:${item.family}:${item.address}`);
      }
    }
  }
  entries.sort();
  return entries.join(",");
}

export class ReconnectController {
  private readonly clock: WakeClock;
  private readonly readInterfaces: () => ReturnType<typeof networkInterfaces>;
  private readonly tickMs: number;
  private readonly driftThresholdMs: number;
  private readonly debounceMs: number;
  private readonly random: () => number;
  private readonly isConnected: () => boolean;
  private readonly onActiveTrigger?: (reason: RecoveryReason) => void;

  private retryCount = 0;
  private lastTriggerAt = -Infinity;
  private lastTickAt: number;
  private lastFingerprint: string;
  private wokenDuringHold: RecoveryReason | undefined;
  private waiter:
    | {
        timer: ReturnType<typeof setTimeout>;
        resolve: (outcome: BackoffOutcome) => void;
      }
    | undefined;

  constructor(options: ReconnectControllerOptions = {}) {
    this.clock = { ...defaultClock, ...options.clock };
    this.readInterfaces = options.readInterfaces ?? networkInterfaces;
    this.tickMs = options.tickMs ?? 5000;
    this.driftThresholdMs = options.driftThresholdMs ?? 10_000;
    this.debounceMs = options.debounceMs ?? 1000;
    this.random = options.random ?? Math.random;
    this.isConnected = options.isConnected ?? (() => true);
    this.onActiveTrigger = options.onActiveTrigger;
    this.lastTickAt = this.clock.now();
    this.lastFingerprint = safeFingerprint(this.readInterfaces);
  }

  get retries(): number {
    return this.retryCount;
  }

  /** Record the end of an attempt and return the next backoff delay in ms. */
  recordDisconnect(connectedAt: number): number {
    if (this.wokenDuringHold) {
      this.resetUnlessNetworkChange(this.wokenDuringHold);
      this.wokenDuringHold = undefined;
      return 0;
    }
    const now = this.clock.now();
    this.retryCount =
      connectedAt && now - connectedAt > 60_000 ? 0 : this.retryCount + 1;
    const ceiling = Math.min(60_000, 1000 * 2 ** Math.min(this.retryCount, 6));
    return 500 + this.random() * ceiling;
  }

  /** Clear pending wake-disconnect flag once a live probe confirms the socket is healthy. */
  markHealthy(): void {
    this.wokenDuringHold = undefined;
  }

  /** Wait for the backoff delay unless a wake or network recovery cancels it early. */
  async waitForBackoff(delayMs: number): Promise<BackoffOutcome> {
    if (delayMs <= 0) {
      return { woken: true, reason: "wake" };
    }
    return await new Promise<BackoffOutcome>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        this.waiter = undefined;
        resolve({ woken: false });
      }, delayMs);
      this.waiter = { timer, resolve };
    });
  }

  /** Trigger fast recovery; coalesces bursts within the debounce window. */
  trigger(reason: RecoveryReason): boolean {
    const now = this.clock.now();
    if (now - this.lastTriggerAt < this.debounceMs) {
      return false;
    }
    this.lastTriggerAt = now;
    if (this.waiter) {
      const pending = this.waiter;
      this.waiter = undefined;
      this.clock.clearTimeout(pending.timer);
      this.resetUnlessNetworkChange(reason);
      pending.resolve({ woken: true, reason });
      return true;
    }
    if (!this.isConnected()) {
      return false;
    }
    this.wokenDuringHold = reason;
    this.onActiveTrigger?.(reason);
    return true;
  }

  /** Clear any wake flag once a fresh connection attempt is underway. */
  beginAttempt(): void {
    this.wokenDuringHold = undefined;
  }

  // Container and VPN interfaces can churn during a server outage; only a
  // wake or a person's request may restart the backoff from zero.
  private resetUnlessNetworkChange(reason: RecoveryReason): void {
    if (reason !== "network_change") {
      this.retryCount = 0;
    }
  }

  /** Inspect clock drift and network interfaces once; returns the reason if triggered. */
  pollOnce(): RecoveryReason | null {
    const now = this.clock.now();
    const elapsed = now - this.lastTickAt;
    this.lastTickAt = now;
    const nextFingerprint = safeFingerprint(this.readInterfaces);
    const networkRecovered =
      nextFingerprint !== this.lastFingerprint && nextFingerprint.length > 0;
    this.lastFingerprint = nextFingerprint;

    if (elapsed > this.tickMs + this.driftThresholdMs) {
      return this.trigger("wake") ? "wake" : null;
    }
    if (networkRecovered) {
      return this.trigger("network_change") ? "network_change" : null;
    }
    return null;
  }

  /** Start the lightweight wake/network monitor; call the returned function to stop it. */
  startMonitor(): () => void {
    this.lastTickAt = this.clock.now();
    this.lastFingerprint = safeFingerprint(this.readInterfaces);
    const interval = this.clock.setInterval(() => {
      this.pollOnce();
    }, this.tickMs);
    if (typeof interval === "object" && "unref" in interval) {
      interval.unref();
    }
    return () => {
      this.clock.clearInterval(interval);
    };
  }
}

function safeFingerprint(
  read: () => ReturnType<typeof networkInterfaces>
): string {
  try {
    return networkFingerprint(read());
  } catch {
    return "";
  }
}
