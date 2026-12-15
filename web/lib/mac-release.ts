import { useQuery } from "@tanstack/react-query";

import {
  downloadPath,
  latestPath,
  releaseManifest,
  signedManifest,
} from "../../src/shared/release";
import type { ReleaseManifest } from "../../src/shared/release";

export type MacArch = "arm64" | "x64";

/** Chromium reports the processor. Safari and Firefox call every Mac Intel. */
export async function architectureHint(browser: {
  userAgentData?: {
    getHighEntropyValues: (
      hints: string[]
    ) => Promise<{ architecture?: string }>;
  };
}): Promise<MacArch | null> {
  const hints = await browser.userAgentData?.getHighEntropyValues([
    "architecture",
  ]);
  if (hints?.architecture === "arm") {
    return "arm64";
  }
  return hints?.architecture === "x86" ? "x64" : null;
}

/** The disk image for one processor, when the published release has it. */
export function macInstaller(
  release: ReleaseManifest | null,
  arch: MacArch
): string | null {
  const artifact = release?.targets[`darwin-${arch}`];
  return release && artifact?.installer
    ? downloadPath(artifact.version ?? release.version, artifact.installer)
    : null;
}

// A link only: the app checks the signature of every update it installs.
async function loadRelease(): Promise<ReleaseManifest | null> {
  const response = await fetch(latestPath, { cache: "no-store" });
  if (!response.ok) {
    return null;
  }
  const signed = signedManifest.safeParse(await response.json());
  if (!signed.success) {
    return null;
  }
  const parsed = releaseManifest.safeParse(JSON.parse(signed.data.manifest));
  return parsed.success ? parsed.data : null;
}

/** The Mac downloads, with this Mac's own processor first. */
export function useMacInstallers() {
  const release = useQuery({
    queryKey: ["helper-release"],
    queryFn: loadRelease,
    staleTime: Infinity,
  });
  const hint = useQuery({
    queryKey: ["mac-architecture"],
    queryFn: async () =>
      await architectureHint(
        navigator as Parameters<typeof architectureHint>[0]
      ),
    staleTime: Infinity,
  });
  const arch = hint.data ?? "arm64";
  const other = arch === "arm64" ? "x64" : "arm64";
  return {
    mine: macInstaller(release.data ?? null, arch),
    other: macInstaller(release.data ?? null, other),
    otherName: other === "x64" ? "Intel Mac" : "Apple silicon Mac",
  };
}
