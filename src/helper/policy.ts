import { readlink } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import { allowsOperation } from "../shared/permissions";
import type { AccessPolicy } from "../shared/protocol";
import {
  defaultBlockMessage,
  isDefaultBlocked,
  privatePaths,
} from "./default-blocks";
import { realpath } from "./files/access";
import { pathOf } from "./state";

function localPath(path: string) {
  return pathOf(path);
}
function unresolved(code: string | undefined, allowOpaque: boolean): boolean {
  return (
    // ENOTDIR: an ancestor is a regular file, so the path is missing.
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    (allowOpaque && (code === "EACCES" || code === "EPERM"))
  );
}

async function canonical(
  path: string,
  allowOpaque = false,
  depth = 0
): Promise<string> {
  if (depth > 64) {
    throw new Error("symlink_resolution_limit");
  }
  try {
    return await realpath(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (!unresolved(code, allowOpaque)) {
      throw error;
    }
    const link = await linkTarget(path, allowOpaque);
    if (link !== null) {
      return await canonical(
        resolve(dirname(path), link),
        allowOpaque,
        depth + 1
      );
    }
    const parent = dirname(path);
    if (parent === path) {
      throw error;
    }
    return join(
      await canonical(parent, allowOpaque, depth + 1),
      basename(path)
    );
  }
}
async function linkTarget(
  path: string,
  allowOpaque: boolean
): Promise<string | null> {
  try {
    return await readlink(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EINVAL" || unresolved(code, allowOpaque)) {
      return null;
    }
    throw error;
  }
}
function inside(path: string, root: string) {
  const tail = relative(root, path);
  return (
    tail === "" ||
    (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`))
  );
}

/** A folder rule's path as this machine resolves it, links included. */
export async function resolvedFolder(path: string): Promise<string> {
  return await canonical(localPath(path));
}
export { inside as insidePath };

let privateRoots: Promise<string[]> | null = null;
/**
 * Keep the literal paths and resolve any visible links or ancestors. The OS
 * can hide some default roots from the helper (for example Messages on macOS).
 * Only default roots can use this fallback. Requested paths must resolve.
 */
async function defaultBlockRoots(): Promise<string[]> {
  privateRoots ??= Promise.all(
    privatePaths.map(async (path) => await canonical(path, true))
  ).then((resolved) => [...new Set([...privatePaths, ...resolved])]);
  return await privateRoots;
}

/**
 * `read` and `write` check the connection's scope for that kind of access.
 * `entry` is a name shown in a folder listing: folder rules apply, but the
 * default secret blocks only stop opening it, not seeing that it exists.
 */
export type FileAccess = "read" | "write" | "entry";

export async function checkFilePath(
  policy: AccessPolicy | undefined,
  path: string,
  access: FileAccess = "read"
) {
  const lexical = localPath(path);
  const target = await canonical(lexical);
  if (
    access !== "entry" &&
    isDefaultBlocked([lexical, target], await defaultBlockRoots())
  ) {
    throw new Error(defaultBlockMessage);
  }
  if (!policy) {
    return;
  }
  const scope =
    access === "write" ? policy.permissions.write : policy.permissions.read;
  if (scope === "off") {
    throw new Error("device_operation_not_allowed");
  }
  await checkFolderRules(policy, lexical, target, scope === "selected");
}

async function checkFolderRules(
  policy: AccessPolicy,
  lexical: string,
  target: string,
  selectedOnly: boolean
) {
  for (const blocked of policy.block) {
    const root = localPath(blocked);
    if (inside(lexical, root) || inside(target, await canonical(root))) {
      throw new Error("folder_access_denied");
    }
  }
  if (!selectedOnly) {
    return;
  }
  const roots = await Promise.all(
    policy.allow.map(async (root) => await canonical(localPath(root)))
  );
  if (!roots.some((root) => inside(target, root))) {
    throw new Error("folder_access_denied");
  }
}

/** Only the default secret blocks, for content the caller already listed. */
export async function checkReadableContent(path: string) {
  await checkFilePath(undefined, path, "read");
}
export function checkOperation(
  policy: AccessPolicy | undefined,
  operation: string
) {
  if (!policy) {
    return;
  }
  if (
    policy.temporary &&
    (policy.permissions.mcp ||
      policy.permissions.desktop ||
      policy.permissions.terminal === "full")
  ) {
    throw new Error("temporary_permission_denied");
  }
  if (!allowsOperation(policy.permissions, operation)) {
    throw new Error("device_operation_not_allowed");
  }
}
