import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stateDir } from "../state";

/**
 * Who controls the physical desktop. One agent at a time, always visible with
 * a Stop action. Stop pauses control until the person chooses Resume on this
 * machine, across helper restarts; nothing resumes it remotely.
 */
interface Controller {
  authority: string;
  since: number;
  lastUsed: number;
}

const pausePath = () => join(stateDir, "desktop-paused");
// An idle controller yields to the next agent after this long.
const idleHandoverMs = 2 * 60_000;

let controller: Controller | undefined;
// Stop takes effect in memory first; the file only carries it across restarts.
let pausedHere = false;
let epoch = 0;
let indicatorShown: () => Promise<boolean> = async () => false;
const names = new Map<string, string>();
const listeners = new Set<() => void>();
let stopControl: (authority?: string) => Promise<void> = async () => {
  /* Set by the desktop plugin. */
};

function changed(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function onDesktopControlChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The UI resolves whether a Stop control is on screen for the current
 * controller, waiting briefly for the on-screen indicator when it must check.
 */
export function setIndicator(shown: () => Promise<boolean>): void {
  indicatorShown = shown;
}

/** Connection names from the last remote list, for the indicator only. */
export function setAgentNames(entries: Iterable<[string, string]>): void {
  names.clear();
  for (const [authority, name] of entries) {
    names.set(authority, name);
  }
  changed();
}

export function setDesktopStop(stop: (authority?: string) => Promise<void>) {
  stopControl = stop;
}

export function desktopPaused(): boolean {
  return pausedHere || existsSync(pausePath());
}

export function desktopController(): {
  authority: string;
  name: string;
} | null {
  return controller
    ? {
        authority: controller.authority,
        name: names.get(controller.authority) ?? "An agent",
      }
    : null;
}

/**
 * Admits one desktop action for an agent and returns a check that throws if
 * Stop, Revoke or a handover happened while the action ran, so a late result
 * is never reported as a fresh success.
 */
const pausedError = () =>
  new Error(
    "desktop_paused: The person at this machine stopped desktop control. They can choose Resume in Hither on this machine."
  );

/** Makes `authority` the controller, unless another agent is still active. */
function takeControl(authority: string): number {
  if (desktopPaused()) {
    throw pausedError();
  }
  const now = Date.now();
  if (
    controller &&
    controller.authority !== authority &&
    now - controller.lastUsed < idleHandoverMs
  ) {
    throw new Error(
      `desktop_busy: ${names.get(controller.authority) ?? "Another agent"} is controlling the desktop. Retry later.`
    );
  }
  if (controller?.authority !== authority) {
    controller = { authority, since: now, lastUsed: now };
    epoch++;
    changed();
  }
  controller.lastUsed = now;
  return epoch;
}

export interface DesktopControl {
  /** Throws if control ended before dispatch: nothing was sent. */
  admit: () => void;
  /** Throws if control ended while the action ran: its effect is unknown. */
  confirm: () => void;
}

export async function acquireDesktop(
  authority: string
): Promise<DesktopControl> {
  const admitted = takeControl(authority);
  // Nothing acts on the desktop until the person can see who and stop it.
  if (!(await indicatorShown())) {
    if (epoch === admitted) {
      releaseController(authority);
    }
    throw new Error(
      "desktop_indicator_unavailable: Hither cannot show its desktop Stop control on this machine, so desktop control is off. Open Hither on this machine, then retry."
    );
  }
  if (epoch !== admitted) {
    throw desktopPaused()
      ? pausedError()
      : new Error("desktop_busy: Desktop control changed hands. Retry later.");
  }
  const current = () =>
    epoch === admitted && controller?.authority === authority;
  return {
    admit: () => {
      if (current()) {
        return;
      }
      throw desktopPaused()
        ? pausedError()
        : new Error(
            "desktop_stopped: Desktop control ended before this action started. Nothing was sent; retry if you still have access."
          );
    },
    confirm: () => {
      if (!current()) {
        throw new Error(
          "desktop_stopped: Desktop control stopped while this action ran. Its effect is unknown; take a fresh snapshot before acting again."
        );
      }
      controller!.lastUsed = Date.now();
    },
  };
}

/** Clears the controller after revocation or idle release, without pausing. */
export function releaseController(authority?: string): void {
  if (
    controller &&
    (authority === undefined || controller.authority === authority)
  ) {
    controller = undefined;
    epoch++;
    changed();
  }
}

/**
 * The person's Stop: pause first, synchronously, so no new input starts, then
 * end the controller's session and release held inputs.
 */
export async function stopDesktop(): Promise<void> {
  pausedHere = true;
  releaseController();
  try {
    writeFileSync(pausePath(), String(Date.now()), { mode: 0o600 });
  } catch (error) {
    // Control stays paused until Resume or restart; only persistence failed.
    console.error("desktop_pause_save_failed", error);
  }
  changed();
  await stopControl();
}

/** Only the person at this machine resumes, from the window or tray. */
export function resumeDesktop(): void {
  try {
    rmSync(pausePath(), { force: true });
  } catch (error) {
    // A missing state directory holds no saved pause.
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") {
      throw error;
    }
  }
  pausedHere = false;
  changed();
}
