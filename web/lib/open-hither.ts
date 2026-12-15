import { useEffect, useRef } from "react";

/**
 * How long the browser gets to hand over to Hither, or to show its own
 * "Open Hither?" question, before this page decides the app isn't installed.
 */
const handoffMs = 2500;

/**
 * A page can't ask whether an app is installed. It can only follow the link
 * and see whether something else takes focus. That is a guess, so callers must
 * keep the download reachable whatever this reports.
 */
export function watchHandoff(target: Window, missing: () => void): () => void {
  const timer = setTimeout(() => {
    stop();
    missing();
  }, handoffMs);
  function stop() {
    clearTimeout(timer);
    target.removeEventListener("blur", stop);
    target.removeEventListener("pagehide", stop);
  }
  target.addEventListener("blur", stop);
  target.addEventListener("pagehide", stop);
  return stop;
}

/** Follows a hither:// link's click and runs `missing` if nothing opened. */
export function useOpenHither(missing: () => void) {
  const stop = useRef<() => void>(undefined);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Cancels the pending focus watch on unmount.
  useEffect(() => () => stop.current?.(), []);
  return {
    onClick: () => {
      stop.current?.();
      stop.current = watchHandoff(window, missing);
    },
  };
}
