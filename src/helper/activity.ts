import { listSessions } from "./terminal/sessions";

let active = 0;
let lastActivity = Date.now();
let updating = false;
/** Unasked restarts also wait out a quiet spell; a person's own needn't. */
export function updateIdle(asked = false): boolean {
  return (
    !updating &&
    active === 0 &&
    (asked || Date.now() - lastActivity >= 5 * 60_000) &&
    !listSessions().some((session) => session.running)
  );
}
export function beginWork(): (() => void) | null {
  if (updating) {
    return null;
  }
  active++;
  lastActivity = Date.now();
  return () => {
    active--;
    lastActivity = Date.now();
  };
}
export function beginUpdate(asked = false): boolean {
  if (!updateIdle(asked)) {
    return false;
  }
  updating = true;
  return true;
}
export function cancelUpdate(): void {
  updating = false;
}

// Recovery runs before the helper admits calls after a login or restart.
export function holdUpdateRecovery(): void {
  updating = true;
}
