import { z } from "zod";

import { defined, shortcut } from "./backend-shortcut";
import type { BackendShortcut } from "./backend-shortcut";

/** The desktop MCP server the helper runs, pinned to the version shortcuts translate for. */
export const desktopPackage = {
  name: "agent-desktop",
  version: "1.2.0",
} as const;

// String lengths are left to the request size limit and the backend.
// One schema per field name: the MCP tool merges every action's fields.
const ref = z.string();
const appName = z.string();
const app = appName.optional();
const windowId = z.string().optional();

// Shortcuts leave out fields that reach past the desktop: file output paths,
// launch arguments, environment and working directory, and forced shortcuts.
export const desktopShortcuts: Record<string, BackendShortcut> = {
  snapshot: shortcut(
    z
      .object({
        app,
        windowId,
        interactiveOnly: z.boolean().optional(),
        compact: z.boolean().optional(),
      })
      .strict(),
    (input) => ({
      name: "desktop_snapshot",
      arguments: defined({
        app: input.app,
        window_id: input.windowId,
        interactive_only: input.interactiveOnly,
        compact: input.compact,
      }),
    })
  ),
  click: shortcut(z.object({ ref }).strict(), (input) => ({
    name: "desktop_click",
    arguments: { ref_id: input.ref },
  })),
  type: shortcut(z.object({ ref, text: z.string() }).strict(), (input) => ({
    name: "desktop_type",
    arguments: { ref_id: input.ref, text: input.text },
  })),
  press: shortcut(
    z.object({ combo: z.string(), app, windowId }).strict(),
    (input) => ({
      name: "desktop_press",
      arguments: defined({
        combo: input.combo,
        app: input.app,
        window_id: input.windowId,
      }),
    })
  ),
  screenshot: shortcut(
    z
      .object({ app, screen: z.number().int().min(0).optional(), windowId })
      .strict(),
    (input) => ({
      name: "desktop_screenshot",
      arguments: defined({
        app: input.app,
        screen: input.screen,
        window_id: input.windowId,
      }),
    })
  ),
  launch: shortcut(z.object({ app: appName }).strict(), (input) => ({
    name: "desktop_launch",
    arguments: { app: input.app },
  })),
};
