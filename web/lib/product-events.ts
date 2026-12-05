import type {
  AppSelection,
  BrowserEvent,
} from "../../src/shared/product-events";

/** Product events go to Hither itself, which forwards them without the visitor's IP. */
const endpoint = "/api/product-events";

function optedOut(): boolean {
  try {
    return (
      navigator.doNotTrack === "1" ||
      window.localStorage.getItem("hither-analytics-opt-out") === "true"
    );
  } catch {
    return navigator.doNotTrack === "1";
  }
}

/** `sendBeacon` survives the navigation a handoff or app link starts. */
function send(event: BrowserEvent): void {
  if (typeof window === "undefined" || optedOut()) {
    return;
  }
  const payload = JSON.stringify(event);
  if (
    navigator.sendBeacon(
      endpoint,
      new Blob([payload], { type: "application/json" })
    )
  ) {
    return;
  }
  fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: payload,
    keepalive: true,
    credentials: "omit",
  }).catch(() => {});
}

/** A random per-browser ID used only for app choice; it never joins an account. */
function visitorId(): string {
  try {
    const stored = window.localStorage.getItem("hither-visitor-id");
    if (stored) {
      return stored;
    }
    const id = `visitor:${crypto.randomUUID()}`;
    window.localStorage.setItem("hither-visitor-id", id);
    return id;
  } catch {
    return `visitor:${crypto.randomUUID()}`;
  }
}

export function reportAppSelected(selection: AppSelection): void {
  if (typeof window === "undefined" || optedOut()) {
    return;
  }
  send({ event: "ai_app_selected", visitor: visitorId(), ...selection });
}

const openedSetups = new Set<string>();
/** Once per page load and connection, however often the setup view polls. */
export function reportSetupOpened(analyticsId: string): void {
  if (openedSetups.has(analyticsId)) {
    return;
  }
  openedSetups.add(analyticsId);
  send({
    event: "setup_opened",
    connection: analyticsId,
    form_factor: window.matchMedia("(pointer: coarse)").matches
      ? "mobile"
      : "desktop",
  });
}
