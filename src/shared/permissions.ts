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
/** Whether `chosen` reaches nothing beyond `max`, comparing every permission. */
export function withinPermissions(
  max: Permissions,
  chosen: Permissions
): boolean {
  const narrowed = narrowPermissions(max, chosen);
  return (Object.keys(chosen) as (keyof Permissions)[]).every(
    (key) => narrowed[key] === chosen[key]
  );
}
/**
 * Folder rules as paths, the way the machine resolves them. Kept beside an
 * approval so later edits can be compared with what the person approved.
 */
export const folderRulesSchema = z
  .object({
    allow: z.array(z.string().min(1).max(4096)).max(200),
    block: z.array(z.string().min(1).max(4096)).max(200),
  })
  .strict();
export type FolderRules = z.infer<typeof folderRulesSchema>;
export const noFolderRules: FolderRules = { allow: [], block: [] };

/**
 * A lexical form for comparing paths: one separator, no "." segments, no
 * trailing separator. Case is kept and ".." matches nothing, so anything
 * ambiguous refuses rather than widens. The helper compares resolved paths.
 */
function normalizeFolder(path: string): string | null {
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.includes("..")) {
    return null;
  }
  const kept = parts.filter(
    (part, index) => part !== "." && (part !== "" || index === 0)
  );
  return kept.join("/") || "/";
}
export function insideFolder(path: string, root: string): boolean {
  const a = normalizeFolder(path);
  const b = normalizeFolder(root);
  if (a === null || b === null) {
    return false;
  }
  return a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
}

/**
 * Whether `chosen` folder rules reach nothing beyond `approved`. Where both
 * limit a file scope to selected folders, each allowed folder must sit inside
 * an approved one; every approved block must stay blocked by the same folder
 * or one containing it. `inside` lets the helper compare resolved paths.
 */
export function withinFolders(
  approved: { permissions: Permissions } & FolderRules,
  chosen: { permissions: Permissions } & FolderRules,
  inside: (path: string, root: string) => boolean = insideFolder
): boolean {
  const bounded = (["read", "write"] as const).some(
    (key) =>
      chosen.permissions[key] === "selected" &&
      approved.permissions[key] === "selected"
  );
  return (
    (!bounded ||
      chosen.allow.every((path) =>
        approved.allow.some((root) => inside(path, root))
      )) &&
    approved.block.every((path) =>
      chosen.block.some((root) => inside(path, root))
    )
  );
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
