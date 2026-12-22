import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { z } from "zod";

import { macUiBundle } from "./bundle-info";

// scripts/build-helper.mjs defines these constants in release executables only.
declare const HITHER_COMPILED: boolean | undefined;
declare const HITHER_RELEASE_KEY: string | undefined;

/**
 * True inside a packaged helper. A source run (`bun src/helper/main.ts`, tests)
 * is development: it finds tools in the checkout and never updates itself.
 */
export const compiled = typeof HITHER_COMPILED === "boolean" && HITHER_COMPILED;

/**
 * The base64 Ed25519 public key that signs this deployment's release
 * manifests. Builds without one never update themselves.
 */
export const releaseKey =
  typeof HITHER_RELEASE_KEY === "string" && HITHER_RELEASE_KEY
    ? HITHER_RELEASE_KEY
    : null;

export const releaseTarget = `${process.platform}-${process.arch}`;
const executableName = process.platform === "win32" ? "hither.exe" : "hither";

/** The Hither.app root when this executable runs from a Mac bundle. */
export function macBundleRoot(executable = process.execPath): string | null {
  return executable.endsWith(".app/Contents/MacOS/Hither")
    ? resolve(dirname(executable), "../..")
    : null;
}

/**
 * Every release has the same shape: the helper, the UI and `tools/` beside a
 * `release.json`. A Mac bundle keeps the helper in `Contents/MacOS`, the UI in
 * its own nested app and the rest in `Contents/Resources`.
 */
function resourceDirectory(): string {
  const bundle = macBundleRoot();
  return bundle
    ? join(bundle, "Contents/Resources")
    : dirname(process.execPath);
}

const releaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  origin: z.url(),
  target: z.string(),
});
export type ReleaseInfo = z.infer<typeof releaseSchema>;

let cachedRelease: ReleaseInfo | null | undefined;
/** The version and service origin this executable was built for, if packaged. */
export function releaseInfo(): ReleaseInfo | null {
  if (cachedRelease !== undefined) {
    return cachedRelease;
  }
  const file = join(resourceDirectory(), "release.json");
  cachedRelease =
    compiled && existsSync(file)
      ? releaseSchema.parse(JSON.parse(readFileSync(file, "utf-8")))
      : null;
  return cachedRelease;
}

/**
 * A source run uses the tools scripts/stage-tools.mjs staged in the release
 * layout; tests may point elsewhere.
 */
function developmentTools(): string {
  return (
    process.env.HITHER_TOOLS_DIR ||
    resolve(import.meta.dirname, "../../dist/tools", releaseTarget)
  );
}

/** The version of an installed Mac bundle, or null when it has none. */
export function bundleVersion(bundle: string): string | null {
  const file = join(bundle, "Contents/Resources/release.json");
  return existsSync(file)
    ? (releaseSchema.safeParse(JSON.parse(readFileSync(file, "utf-8"))).data
        ?.version ?? null)
    : null;
}

/** A Hither-owned tool shipped with this release. Nothing installs at run time. */
export function toolDirectory(name: "agent-desktop" | "chrome-devtools-mcp") {
  return compiled
    ? join(resourceDirectory(), "tools", name)
    : join(developmentTools(), name);
}

/**
 * Runs a bundled JavaScript tool with the helper's own runtime. A release
 * executable is Bun, which acts as the plain Bun CLI for this child only when
 * BUN_BE_BUN is set; a source run uses whichever runtime started it.
 */
export function scriptCommand(script: string, args: string[]) {
  return {
    executable: process.execPath,
    args: [script, ...args],
    env: { BUN_BE_BUN: "1" },
  };
}

/** The native window, tray and Stop UI, when this release ships one. */
export function uiExecutable(): string | null {
  const name = process.platform === "win32" ? "hither-ui.exe" : "hither-ui";
  if (!compiled) {
    const built = [
      process.env.HITHER_UI_EXECUTABLE,
      resolve(import.meta.dirname, "../../native/ui/target/release", name),
      resolve(import.meta.dirname, "../../native/ui/target/debug", name),
    ].find((path) => path !== undefined && path !== "" && existsSync(path));
    return built ?? null;
  }
  const bundle = macBundleRoot();
  const path = bundle
    ? join(bundle, macUiBundle, "Contents/MacOS", name)
    : join(dirname(process.execPath), name);
  return existsSync(path) ? path : null;
}

/**
 * An installed Linux or Windows release lives at `<root>/releases/<version>/`.
 * The root holds the `current` pointer the service and launcher follow.
 */
export function installRoot(): string | null {
  if (!compiled || macBundleRoot()) {
    return null;
  }
  const release = dirname(process.execPath);
  const releases = dirname(release);
  return basename(releases) === "releases" ? dirname(releases) : null;
}

/** The stable path a service starts: `current` follows updates and rollbacks. */
export function currentExecutable(root: string): string {
  return join(root, "current", executableName);
}
