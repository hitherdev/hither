import { z } from "zod";

import { ApiError } from "./api-error";
import { defined, shortcut } from "./backend-shortcut";
import type { BackendShortcut } from "./backend-shortcut";

/** The browser MCP server the helper runs, pinned to the version shortcuts translate for. */
export const browserPackage = {
  name: "chrome-devtools-mcp",
  version: "1.17.0",
} as const;

// String lengths are left to the request size limit and the backend.
// One schema per field name: the MCP tool merges every action's fields.
const ref = z.string();
const profile = z.uuid().optional();

export const browserShortcuts: Record<string, BackendShortcut> = {
  navigate: shortcut(
    z
      .object({
        url: z.string().optional(),
        direction: z.enum(["back", "forward", "reload"]).optional(),
        profile,
      })
      .strict(),
    ({ url, direction }) => {
      if ((url === undefined) === (direction === undefined)) {
        throw new ApiError(
          "browser navigate: url, direction: pass exactly one",
          400,
          {
            next: "Fix the arguments: browser navigate needs url or direction.",
          }
        );
      }
      return {
        name: "navigate_page",
        arguments:
          url === undefined ? { type: direction } : { type: "url", url },
      };
    }
  ),
  snapshot: shortcut(
    z.object({ verbose: z.boolean().optional(), profile }).strict(),
    ({ verbose }) => ({
      name: "take_snapshot",
      arguments: defined({ verbose }),
    })
  ),
  click: shortcut(
    z.object({ ref, doubleClick: z.boolean().optional(), profile }).strict(),
    (input) => ({
      name: "click",
      arguments: defined({ uid: input.ref, dblClick: input.doubleClick }),
    })
  ),
  fill: shortcut(
    z.object({ ref, value: z.string(), profile }).strict(),
    (input) => ({
      name: "fill",
      arguments: { uid: input.ref, value: input.value },
    })
  ),
  screenshot: shortcut(
    z
      .object({
        ref: ref.optional(),
        fullPage: z.boolean().optional(),
        format: z.enum(["png", "jpeg", "webp"]).optional(),
        profile,
      })
      .strict(),
    (input) => ({
      name: "take_screenshot",
      arguments: defined({
        uid: input.ref,
        fullPage: input.fullPage,
        format: input.format,
      }),
    })
  ),
  profiles: shortcut(z.object({}).strict(), () => ({
    name: "profiles/list",
    arguments: {},
  })),
  /** Hands the agent browser to the next agent now, not after two idle minutes. */
  release: shortcut(z.object({}).strict(), () => ({
    name: "browser/release",
    arguments: {},
  })),
};
