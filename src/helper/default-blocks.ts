import { opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { configSources } from "./mcp";
import { stateDir } from "./state";

/**
 * What the helper never lets an agent open, whatever the connection allows:
 * credential, browser and helper folders, and `.env` files. File tools and
 * sandboxed Terminal both read this list; full Terminal access ignores it.
 */
const home = homedir();
const inHome = (...paths: string[]) => paths.map((path) => join(home, path));

export const privatePaths = [
  ...inHome(
    ".ssh",
    ".aws",
    ".azure",
    ".gnupg",
    ".kube",
    ".docker",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".password-store",
    ".claude",
    ".claude.json",
    ".codex",
    ".cursor",
    ".codeium",
    ".config/Claude",
    "Library/Application Support/Claude",
    ".config/gh",
    ".config/gcloud",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/net.imput.helium",
    ".mozilla",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Messages",
    "Library/Mail",
    "Library/Safari",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/BraveSoftware",
    "Library/Application Support/Microsoft Edge",
    "Library/Application Support/net.imput.helium",
    "Library/Application Support/Firefox"
  ),
  stateDir,
  ...configSources().map((source) => source.path),
  ...(process.env.CODEX_HOME ? [process.env.CODEX_HOME] : []),
];

/** Committed templates hold placeholder values, so they stay readable. */
export const envTemplateSuffixes = ["example", "sample", "template", "dist"];

/** `.env` and `.env.*`, except the template names above. */
function isSecretEnvFile(name: string): boolean {
  if (name === ".env") {
    return true;
  }
  if (!name.startsWith(".env.") || name.length === ".env.".length) {
    return false;
  }
  return !envTemplateSuffixes.includes(name.slice(".env.".length));
}

export const defaultBlockMessage =
  "secret_path_blocked: Hither never opens .env files, SSH, cloud and Git credentials, browser data or its own state. Files named .env.example, .env.sample, .env.template and .env.dist stay readable. Ask the person to copy what you need into another file.";

function inside(path: string, root: string) {
  const tail = relative(root, path);
  return (
    tail === "" ||
    (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`))
  );
}

/**
 * Checks both the path as written and where it really leads, so a symlink
 * can't reach a blocked file under another name. `roots` holds the private
 * paths in both spellings.
 */
export function isDefaultBlocked(
  paths: readonly string[],
  roots: readonly string[]
): boolean {
  return paths.some(
    (path) =>
      isSecretEnvFile(basename(path)) ||
      roots.some((root) => inside(path, root))
  );
}

/** Bounds one listing: large trees cost time on every sandboxed command. */
const scanEntries = 20_000;
const skippedFolders = new Set([
  "node_modules",
  ".git",
  ".cache",
  ".npm",
  ".cargo",
  ".rustup",
  ".local",
  "Library",
]);

/** `.env` files up to `depth` folders below `root`, for literal sandbox denies. */
export async function secretEnvFiles(
  root: string,
  depth: number
): Promise<string[]> {
  const found: string[] = [];
  const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
  let seen = 0;
  for (let next = queue.shift(); next && seen < scanEntries;) {
    seen += await scanFolder(next, depth, queue, found);
    next = queue.shift();
  }
  return found;
}

async function scanFolder(
  folder: { path: string; depth: number },
  depth: number,
  queue: { path: string; depth: number }[],
  found: string[]
): Promise<number> {
  let seen = 0;
  try {
    for await (const entry of await opendir(folder.path)) {
      seen++;
      const path = join(folder.path, entry.name);
      if (!entry.isDirectory() && isSecretEnvFile(entry.name)) {
        found.push(path);
      } else if (
        entry.isDirectory() &&
        folder.depth < depth &&
        !skippedFolders.has(entry.name) &&
        !privatePaths.includes(path)
      ) {
        queue.push({ path, depth: folder.depth + 1 });
      }
    }
  } catch {
    // An unreadable folder is unreadable inside the sandbox too.
  }
  return seen;
}
