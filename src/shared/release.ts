import { z } from "zod";

/** Every OS and processor a helper release is built for. */
const releaseTargets = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
] as const;
export type ReleaseTarget = (typeof releaseTargets)[number];

const releaseVersion = z.string().regex(/^\d+\.\d+\.\d+$/);
const artifactFile =
  /^(?:hither-(?:linux|win32)-(?:arm64|x64)\.tar\.gz|Hither-mac-(?:arm64|x64)\.zip)$/;

const installerFile = /^Hither-mac-(?:arm64|x64)\.dmg$/;

const artifact = z.object({
  file: z.string().regex(artifactFile),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive().max(500_000_000),
  /** The disk image people download by hand; updates use the archive. */
  installer: z.string().regex(installerFile).optional(),
  /** The earlier release this target still uses, when the latest skipped it. */
  version: releaseVersion.optional(),
});
export type ReleaseArtifact = z.infer<typeof artifact>;
export const releaseManifest = z.object({
  version: releaseVersion,
  origin: z.url(),
  targets: z.partialRecord(z.enum(releaseTargets), artifact),
});
export type ReleaseManifest = z.infer<typeof releaseManifest>;

/**
 * `latest.json` carries the manifest's exact text and an Ed25519 signature
 * over its UTF-8 bytes. Helpers trust only the key built into them.
 */
export const signedManifest = z.object({
  manifest: z.string().max(65_536),
  signature: z.base64(),
});

export const latestPath = "/downloads/latest.json";
export const downloadPath = (version: string, file: string) =>
  `/downloads/${releaseVersion.parse(version)}/${file}`;
/** R2 keys behind those paths; published releases are immutable. */
export const latestKey = "helper/latest.json";
export const downloadKey = (version: string, file: string) =>
  `helper/${version}/${file}`;
export const downloadPattern =
  /^\/downloads\/(\d+\.\d+\.\d+)\/((?:hither-(?:linux|win32)-(?:arm64|x64)\.tar\.gz|Hither-mac-(?:arm64|x64)\.(?:zip|dmg)))$/;

export function downloadType(file: string): string {
  if (file.endsWith(".dmg")) {
    return "application/x-apple-diskimage";
  }
  return file.endsWith(".zip") ? "application/zip" : "application/gzip";
}

export function newerRelease(version: string, current: string): boolean {
  const incoming = releaseVersion.parse(version).split(".").map(Number);
  const installed = releaseVersion.parse(current).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const next = incoming[i] ?? 0;
    const prev = installed[i] ?? 0;
    if (next !== prev) {
      return next > prev;
    }
  }
  return false;
}
