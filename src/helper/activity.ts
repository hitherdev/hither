import { listSessions } from "./terminal/sessions";

let active = 0;
let lastActivity = Date.now();
let updating = false;
export function updateIdle(now = Date.now()): boolean {
  return (
    !updating &&
    active === 0 &&
    now - lastActivity >= 5 * 60_000 &&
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
export function beginUpdate(): boolean {
  if (!updateIdle()) {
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
