import { z } from "zod";

const releaseVersion = z.string().regex(/^\d+\.\d+\.\d+$/);
const archive = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive().max(250_000_000),
});
export const macRelease = z.object({
  version: releaseVersion,
  origin: z.url(),
  architectures: z.object({ arm64: archive, x64: archive }),
});
export type MacRelease = z.infer<typeof macRelease>;
export const archivePath = (version: string, arch: "arm64" | "x64") =>
  `/downloads/mac/${version}/Hither-mac-${arch}.zip`;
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
