import type { z } from "zod";

/** The `{ name, arguments }` pair that `browser.call` and `desktop.call` send to the backend MCP server. */
export interface BackendCall {
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * An MCP shortcut action: a backend-neutral input schema and its translation
 * into one call on the backend that is bundled today.
 */
export interface BackendShortcut {
  schema: z.ZodObject;
  translate: (input: Record<string, unknown>) => BackendCall;
}

export function shortcut<S extends z.ZodObject>(
  schema: S,
  translate: (input: z.output<S>) => BackendCall
): BackendShortcut {
  return { schema, translate: (input) => translate(schema.parse(input)) };
}

/** Drops unset fields so the backend sees only what the agent chose. */
export function defined(
  fields: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
}
