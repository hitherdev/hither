import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";

type Inhibitor = (reason: string) => ChildProcess | undefined;

/** Starts the OS's own sleep blocker; none needs elevated rights. */
function osInhibitor(reason: string): ChildProcess | undefined {
  if (process.platform === "darwin") {
    // -w exits with the helper, even after SIGKILL.
    return spawn("caffeinate", ["-i", "-s", "-w", String(process.pid)], {
      stdio: "ignore",
    });
  }
  if (process.platform === "linux") {
    return spawn(
      "systemd-inhibit",
      [
        "--what=idle:sleep",
        "--who=Hither",
        "--why",
        reason,
        "--mode=block",
        "sleep",
        "infinity",
      ],
      { stdio: "ignore" }
    );
  }
  return undefined;
}

/**
 * A shared keep-awake: holders share one inhibitor process, started by the
 * first and stopped by the last release. Where none can run (Windows, no
 * systemd-inhibit, no logind) holding is a quiet no-op.
 */
export function keepAwake(
  inhibitor: Inhibitor = osInhibitor
): (reason: string) => () => void {
  let holders = 0;
  let child: ChildProcess | undefined;
  const forget = (gone: ChildProcess) => {
    if (child === gone) {
      child = undefined;
      process.off("exit", stop);
    }
  };
  function stop() {
    const running = child;
    if (running) {
      forget(running);
      running.kill();
    }
  }
  const start = (reason: string) => {
    let started: ChildProcess | undefined;
    try {
      started = inhibitor(reason);
    } catch {
      return;
    }
    if (!started) {
      return;
    }
    const current = started;
    current.on("error", () => forget(current));
    current.once("exit", () => forget(current));
    current.unref();
    child = current;
    process.once("exit", stop);
  };
  return (reason) => {
    holders++;
    if (holders === 1) {
      start(reason);
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      holders--;
      if (holders === 0) {
        stop();
      }
    };
  };
}

/** Keeps the computer from sleeping until the returned release is called. */
export const holdAwake = keepAwake();
