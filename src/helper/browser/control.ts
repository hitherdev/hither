import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stateDir } from "../state";

/**
 * Who controls each agent browser profile: one agent at a time, or the person
 * after Take over. Keys are "blank" or a copy's ID. Page references (snapshot
 * uids) belong to the controller that took the snapshot, in this control
 * period and on this browser process; anything else needs a fresh snapshot.
 */
interface Profile {
  controller?: { authority: string; lastUsed: number };
  /** Bumps whenever control changes hands, so a late result is never fresh. */
  control: number;
  /** Bumps whenever page references stop meaning what they meant. */
  refs: number;
  /** `refs` when the controller last took a snapshot. */
  snapshot?: number;
}

// An idle agent yields the profile to the next one after this long.
const idleHandoverMs = 2 * 60_000;
const profiles = new Map<string, Profile>();
const revocations = new Map<string, number>();
let revokedBefore = 0;
const listeners = new Set<() => void>();
const names = new Map<string, string>();

const heldPath = () => join(stateDir, "browser-held");
/** The profile the person took over; it survives a helper restart. */
let held: string | null | undefined;

function heldProfile(): string | null {
  if (held === undefined) {
    try {
      held = readFileSync(heldPath(), "utf-8").trim() || null;
    } catch {
      held = null;
    }
  }
  return held;
}

function profile(key: string): Profile {
  let state = profiles.get(key);
  if (!state) {
    state = { control: 0, refs: 0 };
    profiles.set(key, state);
  }
  return state;
}

function changed(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function onBrowserControlChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Connection names from the last remote list, for the window only. */
export function setBrowserAgentNames(
  entries: Iterable<[string, string]>
): void {
  names.clear();
  for (const [authority, name] of entries) {
    names.set(authority, name);
  }
}

export function browserControl(key: string): {
  controller: string | null;
  heldByPerson: boolean;
} {
  const current = profiles.get(key)?.controller;
  return {
    controller: current ? (names.get(current.authority) ?? "An agent") : null,
    heldByPerson: heldProfile() === key,
  };
}

/** Connections that have used a browser, for reconciliation after reconnect. */
export function browserUsers(): string[] {
  return [
    ...new Set(
      [...profiles.values()].flatMap((p) =>
        p.controller ? [p.controller.authority] : []
      )
    ),
  ];
}

const heldError = () =>
  new Error(
    "browser_taken_over: The person at this machine took over the agent browser. Nothing was sent. Ask them to choose Return control in Hither when they finish, then take a fresh snapshot."
  );

export interface BrowserControl {
  /** Throws if control ended before dispatch: nothing was sent. */
  admit: () => void;
  /** Throws if control ended while the call ran: its effect is unknown. */
  confirm: () => void;
}

/** Refuses a revoked connection, the person's hold or another active agent. */
function checkAdmission(
  key: string,
  authority: string,
  checkedAt: number | undefined
): Profile {
  const cutoff = Math.max(revokedBefore, revocations.get(authority) ?? 0);
  if (cutoff && (checkedAt ?? 0) <= cutoff) {
    throw new Error("connection_policy_changed");
  }
  if (heldProfile() === key) {
    throw heldError();
  }
  const state = profile(key);
  const current = state.controller;
  if (
    current &&
    current.authority !== authority &&
    Date.now() - current.lastUsed < idleHandoverMs
  ) {
    throw new Error(
      `browser_busy: ${names.get(current.authority) ?? "Another agent"} is using this agent browser profile. Nothing was sent. Retry in a few minutes.`
    );
  }
  return state;
}

/** Makes `authority` the controller; a new one starts with no valid refs. */
function take(state: Profile, authority: string): void {
  if (state.controller?.authority !== authority) {
    state.controller = { authority, lastUsed: Date.now() };
    state.control++;
    state.refs++;
    changed();
  }
  state.controller.lastUsed = Date.now();
}

/**
 * Admits one browser call for `authority` on profile `key`. Another agent
 * active in the last two minutes, the person's Take over, or a revocation
 * refuses it before anything starts. A call with page references needs a
 * snapshot taken in this control period.
 */
export function acquireBrowser(
  key: string,
  authority: string,
  checkedAt: number | undefined,
  tool: string,
  args: unknown
): BrowserControl {
  const state = checkAdmission(key, authority, checkedAt);
  take(state, authority);
  if (usesPageRefs(args) && state.snapshot !== state.refs) {
    throw new Error(
      "browser_snapshot_required: Page references from before this browser restarted, navigated or changed hands are no longer valid. Nothing was sent. Take a fresh snapshot, then use its refs."
    );
  }
  const { control: admitted, refs } = state;
  const live = () =>
    state.control === admitted &&
    state.controller?.authority === authority &&
    heldProfile() !== key;
  return {
    admit: () => {
      if (live()) {
        return;
      }
      throw heldProfile() === key
        ? heldError()
        : new Error(
            "browser_stopped: Control of the agent browser ended before this call started. Nothing was sent; retry if you still have access."
          );
    },
    confirm: () => {
      if (!live()) {
        throw new Error(
          "browser_control_lost: Control of the agent browser changed while this call ran. Its effect is unknown; take a fresh snapshot before acting again."
        );
      }
      state.controller!.lastUsed = Date.now();
      if (snapshotTools.has(tool) && state.refs === refs) {
        state.snapshot = refs;
      } else if (navigationTools.has(tool)) {
        state.refs++;
      }
    },
  };
}

const snapshotTools = new Set(["take_snapshot"]);
const navigationTools = new Set([
  "navigate_page",
  "new_page",
  "select_page",
  "close_page",
]);

/** Whether arguments name an element from a snapshot (`uid`, `from_uid`…). */
function usesPageRefs(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(usesPageRefs);
  }
  if (value && typeof value === "object") {
    return Object.entries(value).some(
      ([key, item]) => /(?:^|_)uid$/.test(key) || usesPageRefs(item)
    );
  }
  return false;
}

/** The agent's own release: the next agent may take the profile now. */
export function releaseBrowser(authority: string): boolean {
  let released = false;
  for (const state of profiles.values()) {
    if (state.controller?.authority === authority) {
      state.controller = undefined;
      state.control++;
      state.refs++;
      released = true;
    }
  }
  if (released) {
    changed();
  }
  return released;
}

/** Revocation: release, and refuse calls checked before `before`. */
export function revokeBrowser(authority?: string, before = Date.now()): void {
  if (authority === undefined) {
    revokedBefore = Math.max(revokedBefore, before);
    for (const state of profiles.values()) {
      if (state.controller) {
        state.controller = undefined;
        state.control++;
        state.refs++;
      }
    }
    changed();
    return;
  }
  revocations.set(authority, Math.max(before, revocations.get(authority) ?? 0));
  while (revocations.size > 1024) {
    const oldest = revocations.keys().next().value!;
    revokedBefore = Math.max(revokedBefore, revocations.get(oldest)!);
    revocations.delete(oldest);
  }
  releaseBrowser(authority);
}

/** Releases connections no longer allowed the browser, after a reconnect. */
export function reconcileBrowser(active: readonly string[]): void {
  for (const authority of browserUsers()) {
    if (!active.includes(authority)) {
      revokeBrowser(authority);
    }
  }
}

/** The browser process for `key` exited: its pages and refs are gone. */
export function browserExited(key: string): void {
  const state = profiles.get(key);
  if (state) {
    state.refs++;
  }
}

/**
 * The person's Take over: synchronously first, so no agent call starts on
 * this profile, then it is saved so a restart keeps it theirs.
 */
export function takeOverBrowser(key: string): void {
  held = key;
  const state = profile(key);
  state.controller = undefined;
  state.control++;
  state.refs++;
  try {
    writeFileSync(heldPath(), key, { mode: 0o600 });
  } catch (error) {
    // The hold stays in memory until Return control or restart.
    console.error("browser_hold_save_failed", error);
  }
  changed();
}

/** Only the person returns control, from the window, tray or CLI. */
export function returnBrowser(): void {
  const key = heldProfile();
  held = null;
  try {
    rmSync(heldPath(), { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") {
      throw error;
    }
  }
  if (key) {
    // The person may have changed every page: nothing from before is valid.
    profile(key).refs++;
  }
  changed();
}

export function browserHeld(): string | null {
  return heldProfile();
}
