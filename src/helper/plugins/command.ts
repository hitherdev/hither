import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { isSea } from "node:sea";
import { promisify } from "node:util";

import { stateDir } from "../state";

const execute = promisify(execFile);
const READY_MARKER = ".ready";
const DEFAULT_FAST_FAIL_MS = 2000;
const DEFAULT_INSTALL_TIMEOUT_MS = 180_000;

export interface ResolvedCommand {
  executable: string;
  args: string[];
}

export interface BundledToolSpec {
  packageName: string;
  version: string;
  /** Install target passed to npm; defaults to `${packageName}@${version}`. */
  spec?: string;
  /** Prefix for fast-fail and install errors, e.g. "browser" or "desktop". */
  errorPrefix: string;
  /** Runs inside the staging directory before atomic rename into the cache. */
  prepare?: (packageDir: string) => Promise<void>;
  /** Turns an installed package directory into an executable invocation. */
  resolveCommand: (packageDir: string, args: string[]) => ResolvedCommand;
}

export interface EnsureToolOptions {
  root?: string;
  fastFailMs?: number;
  installTimeoutMs?: number;
}

interface PendingInstall {
  promise: Promise<string>;
  error?: unknown;
}

const installations = new Map<string, PendingInstall>();

export function runtimeDirectory(): string {
  return process.env.HITHER_RUNTIME_DIR || dirname(process.execPath);
}

export function runtimeNode(): string {
  const binary = join(
    runtimeDirectory(),
    process.platform === "win32" ? "node.exe" : "node"
  );
  if (existsSync(binary)) {
    return binary;
  }
  return isSea() ? "node" : process.execPath;
}

export function runtimeNpm(): ResolvedCommand {
  const runtime = runtimeDirectory();
  const node = runtimeNode();
  const cliCandidates = [
    join(runtime, "../lib/npm/bin/npm-cli.js"),
    join(runtime, "node_modules/npm/bin/npm-cli.js"),
    join(runtime, "../lib/node_modules/npm/bin/npm-cli.js"),
  ];
  for (const candidate of cliCandidates) {
    if (existsSync(candidate)) {
      return { executable: node, args: [candidate] };
    }
  }
  const npmBin = join(
    runtime,
    process.platform === "win32" ? "npm.cmd" : "npm"
  );
  return { executable: existsSync(npmBin) ? npmBin : "npm", args: [] };
}

function sanitizePackageName(name: string): string {
  return name.replaceAll("/", "+").replaceAll(/[^a-zA-Z0-9._+-]/g, "_");
}

function defaultToolsRoot(): string {
  return join(stateDir, "tools");
}

export function toolDirectory(
  spec: BundledToolSpec,
  root = defaultToolsRoot()
): string {
  return join(root, `${sanitizePackageName(spec.packageName)}@${spec.version}`);
}

function packagePath(dir: string, packageName: string): string {
  return join(dir, "node_modules", ...packageName.split("/"));
}

export function cachedBundledTool(
  spec: BundledToolSpec,
  args: string[],
  root = defaultToolsRoot()
): ResolvedCommand | undefined {
  const dir = toolDirectory(spec, root);
  if (!existsSync(join(dir, READY_MARKER))) {
    return undefined;
  }
  return spec.resolveCommand(packagePath(dir, spec.packageName), args);
}

function getOrStartInstall(
  key: string,
  spec: BundledToolSpec,
  root: string,
  timeoutMs: number
): PendingInstall {
  const existing = installations.get(key);
  if (existing?.error !== undefined) {
    installations.delete(key);
    throw existing.error;
  }
  return existing ?? startInstall(key, spec, root, timeoutMs);
}

export async function ensureBundledTool(
  spec: BundledToolSpec,
  args: string[],
  options: EnsureToolOptions = {}
): Promise<ResolvedCommand> {
  const root = options.root ?? defaultToolsRoot();
  const cached = cachedBundledTool(spec, args, root);
  if (cached) {
    return cached;
  }
  const key = `${root}:${spec.packageName}@${spec.version}`;
  const current = getOrStartInstall(
    key,
    spec,
    root,
    options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS
  );
  const fastFailMs = options.fastFailMs ?? DEFAULT_FAST_FAIL_MS;
  try {
    const dir = await raceFastFail(
      current.promise,
      fastFailMs,
      spec.errorPrefix
    );
    return spec.resolveCommand(packagePath(dir, spec.packageName), args);
  } catch (error) {
    if (installations.get(key) === current && current.error !== undefined) {
      installations.delete(key);
    }
    throw error;
  }
}

function startInstall(
  key: string,
  spec: BundledToolSpec,
  root: string,
  timeoutMs: number
): PendingInstall {
  const entry: PendingInstall = { promise: Promise.resolve(root) };
  entry.promise = runInstall(
    key,
    entry,
    async () => await installTool(spec, root, timeoutMs)
  );
  // A failure nobody awaited is reported to the next caller instead.
  void entry.promise.catch(() => null);
  installations.set(key, entry);
  return entry;
}

async function runInstall(
  key: string,
  entry: PendingInstall,
  install: () => Promise<string>
): Promise<string> {
  try {
    const dir = await install();
    if (installations.get(key) === entry) {
      installations.delete(key);
    }
    return dir;
  } catch (error) {
    // Set inside the chain so every caller awaiting this install sees it.
    entry.error = error;
    throw error;
  }
}

async function raceFastFail<T>(
  promise: Promise<T>,
  fastFailMs: number,
  prefix: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `${prefix}_installing: wait a few seconds and retry; no ${prefix} action ran`
            )
          );
        }, fastFailMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function installTool(
  spec: BundledToolSpec,
  root: string,
  timeoutMs: number
): Promise<string> {
  const target = toolDirectory(spec, root);
  if (existsSync(join(target, READY_MARKER))) {
    return target;
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(root, ".tmp-"));
  try {
    const npm = runtimeNpm();
    const installSpec = spec.spec ?? `${spec.packageName}@${spec.version}`;
    try {
      await execute(
        npm.executable,
        [
          ...npm.args,
          "install",
          "--no-save",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--prefix",
          staging,
          installSpec,
        ],
        {
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...process.env,
            PATH: `${runtimeDirectory()}${delimiter}${process.env.PATH ?? ""}`,
          },
        }
      );
    } catch (error) {
      console.error(`${spec.errorPrefix}_install_failed`, error);
      throw new Error(`${spec.errorPrefix}_install_failed`, { cause: error });
    }
    const pkgDir = packagePath(staging, spec.packageName);
    if (spec.prepare) {
      await spec.prepare(pkgDir);
    }
    await writeFile(join(staging, READY_MARKER), `${spec.version}\n`, {
      mode: 0o600,
    });
    await commitStaging(staging, target);
    await pruneOldVersions(root, spec.packageName, spec.version);
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => null);
  }
}

async function commitStaging(staging: string, target: string): Promise<void> {
  try {
    await rename(staging, target);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    const raceWon =
      (code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM") &&
      existsSync(join(target, READY_MARKER));
    if (!raceWon) {
      throw error;
    }
  }
}

async function pruneOldVersions(
  root: string,
  packageName: string,
  keepVersion: string
): Promise<void> {
  const prefix = `${sanitizePackageName(packageName)}@`;
  const keep = `${prefix}${keepVersion}`;
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || entry === keep) {
      continue;
    }
    await rm(join(root, entry), { recursive: true, force: true }).catch(
      () => null
    );
  }
}
