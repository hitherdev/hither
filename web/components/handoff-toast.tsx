import { Check, CircleAlert } from "lucide-react";
import type { MouseEvent } from "react";
import { toast } from "sonner";

import type { Handoff } from "../lib/mcp-apps";
import { reportAppSelected } from "../lib/product-events";
import { Toaster } from "./ui/sonner";

/**
 * Say in one line what was copied and where a link is taking the person, then
 * go there once the line has been read. iOS opens an app's universal link
 * (Claude, ChatGPT) only for a navigation the tap itself started, so there
 * the link opens straight from the tap and the toast shows on the Hither tab.
 */
let currentToast: string | number | undefined;

/** Long enough to read "MCP link copied. Opening ChatGPT plugins…". */
const leaveDelay = 2000;

/**
 * Call from a click or menu select so the clipboard write has user activation.
 * With `leaveTo`, this page goes there after the toast, unless copying failed.
 */
export async function startHandoff(handoff: Handoff, leaveTo?: string) {
  const copied = await copyHandoff(handoff);
  if (currentToast !== undefined) {
    toast.dismiss(currentToast);
  }
  const leaving = copied && leaveTo !== undefined;
  currentToast = toast(
    copied ? handoff.message : "Couldn't copy. Find the link under All apps.",
    {
      duration: toastDuration(copied, leaving, handoff.fallback !== undefined),
      ...fallbackAction(handoff.fallback),
      icon: copied ? (
        <Check size={16} aria-hidden="true" />
      ) : (
        <CircleAlert size={16} aria-hidden="true" />
      ),
    }
  );
  if (leaving) {
    window.setTimeout(() => {
      window.location.assign(leaveTo);
    }, leaveDelay);
  }
}

async function copyHandoff(handoff: Handoff) {
  const copied = handoff.copy === undefined || (await copyText(handoff.copy));
  if (copied && handoff.selection) {
    reportAppSelected(handoff.selection);
  }
  return copied;
}

/** An app link leaves this page open, so the way to get the app stays on screen. */
function toastDuration(copied: boolean, leaving: boolean, fallback: boolean) {
  if (!copied || fallback) {
    return 6000;
  }
  return leaving ? leaveDelay : 3000;
}

function fallbackAction(fallback: Handoff["fallback"]) {
  if (!fallback) {
    return {};
  }
  return {
    action: {
      label: fallback.label,
      onClick: () => {
        window.open(fallback.href, "_blank", "noopener");
      },
    },
  };
}

/** A handoff link's click: on iOS or a modified click it opens now, otherwise after the toast. */
export function followHandoff(
  event: MouseEvent<HTMLAnchorElement>,
  handoff: Handoff
) {
  const opensNow =
    tapMustOpenAppLinks() ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey;
  if (opensNow) {
    void startHandoff(handoff);
    return;
  }
  event.preventDefault();
  void startHandoff(handoff, handoff.href);
}

/** iPadOS reports a Mac user agent, so a touch screen marks it. */
function tapMustOpenAppLinks() {
  const { userAgent, maxTouchPoints } = navigator;
  return (
    /iPhone|iPad|iPod/.test(userAgent) ||
    (userAgent.includes("Macintosh") && maxTouchPoints > 1)
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyWithSelection(text);
  }
}

/** The Clipboard API is missing on plain-HTTP pages and some older browsers. */
function copyWithSelection(text: string) {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  try {
    field.select();
    // oxlint-disable-next-line typescript/no-deprecated -- The only copy path without the Clipboard API.
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

export function HandoffToaster() {
  return (
    <Toaster
      position="bottom-center"
      visibleToasts={1}
      mobileOffset={{
        left: 16,
        right: 16,
        bottom: "max(20px, env(safe-area-inset-bottom))",
      }}
    />
  );
}
