import { z } from "zod";

import type { Operation } from "./operation-types";
import type { Capability } from "./product-events";

/**
 * How far file reads or writes reach. "selected" is limited to the
 * connection's allowed folders; "all" reaches everywhere. Blocked folders and
 * the helper's default secret blocks apply to both.
 */
const folderScopeSchema = z.enum(["off", "selected", "all"]);
export type FolderScope = z.infer<typeof folderScopeSchema>;

export const permissionsSchema = z
  .object({
    read: folderScopeSchema,
    write: folderScopeSchema,
    terminal: z.enum(["off", "sandboxed", "full"]),
    browser: z.boolean(),
    desktop: z.boolean(),
    mcp: z.boolean(),
  })
  .strict();
export type Permissions = z.infer<typeof permissionsSchema>;

export const defaultPermissions: Permissions = {
  read: "all",
  write: "all",
  terminal: "sandboxed",
  browser: true,
  desktop: false,
  mcp: false,
};
export const allPermissions: Permissions = {
  ...defaultPermissions,
  terminal: "full",
  mcp: true,
  desktop: true,
};

const operationPermissions: Record<Operation, readonly (keyof Permissions)[]> =
  {
    "files.read": ["read"],
    "files.list": ["read"],
    "files.stat": ["read"],
    "files.search": ["read"],
    "files.write": ["write"],
    "files.edit": ["write"],
    "shell.exec": ["terminal"],
    "shell.start": ["terminal"],
    "shell.read": ["terminal"],
    "shell.write": ["terminal"],
    "shell.status": ["terminal"],
    "shell.kill": ["terminal"],
    "shell.list": ["terminal"],
    "browser.call": ["browser"],
    "desktop.call": ["desktop"],
    "bulk.export": ["read"],
    "bulk.upload": ["write"],
    "bulk.status": ["read", "write"],
    "bulk.cancel": ["read", "write"],
    "mcp.servers": ["mcp"],
    "mcp.tools": ["mcp"],
    "mcp.call": ["mcp"],
  };
export function allowsOperation(
  permissions: Permissions,
  operation: string
): boolean {
  if (!Object.hasOwn(operationPermissions, operation)) {
    return false;
  }
  return operationPermissions[operation as Operation].some((choice) =>
    grants(permissions, choice)
  );
}
const capabilities: Record<keyof Permissions, Capability> = {
  read: "files_read",
  write: "files_write",
  terminal: "terminal",
  browser: "browser",
  desktop: "desktop",
  mcp: "local_mcp",
};
/** The analytics label for what an operation uses; transfers are their own. */
export function operationCapability(operation: string): Capability {
  if (operation.startsWith("bulk.")) {
    return "transfer";
  }
  if (!Object.hasOwn(operationPermissions, operation)) {
    return "other";
  }
  const [permission] = operationPermissions[operation as Operation];
  return permission ? capabilities[permission] : "other";
}
/** Whether a permission is on at all, whatever its reach. */
export function grants(permissions: Permissions, choice: keyof Permissions) {
  const value = permissions[choice];
  return typeof value === "boolean" ? value : value !== "off";
}
function reach(verb: string, scope: FolderScope) {
  return scope === "selected" ? `${verb} in selected folders` : verb;
}
/** "read, change in selected folders", or null when files are off. */
export function describeFileAccess(permissions: Permissions): string | null {
  const labels = [];
  if (permissions.read !== "off") {
    labels.push(reach("read", permissions.read));
  }
  if (permissions.write !== "off") {
    labels.push(reach("change", permissions.write));
  }
  return labels.length ? labels.join(", ") : null;
}
const scopeRank: Record<FolderScope, number> = { off: 0, selected: 1, all: 2 };
function narrowScope(a: FolderScope, b: FolderScope): FolderScope {
  return scopeRank[a] <= scopeRank[b] ? a : b;
}
export function narrowPermissions(
  requested: Permissions,
  chosen: Permissions
): Permissions {
  let { terminal } = chosen;
  if (requested.terminal === "off") {
    terminal = "off";
  }
  if (requested.terminal === "sandboxed" && terminal === "full") {
    terminal = "sandboxed";
  }
  return {
    read: narrowScope(requested.read, chosen.read),
    write: narrowScope(requested.write, chosen.write),
    terminal,
    browser: requested.browser && chosen.browser,
    desktop: requested.desktop && chosen.desktop,
    mcp: requested.mcp && chosen.mcp,
  };
}
