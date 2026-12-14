import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  downloadPath,
  latestPath,
  releaseManifest,
  signedManifest,
} from "../../src/shared/release";
import type { ReleaseManifest } from "../../src/shared/release";
import { finePrint } from "./site-chrome";
import { Button } from "./ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";

export async function architectureHint(browser: {
  userAgentData?: {
    getHighEntropyValues: (
      hints: string[]
    ) => Promise<{ architecture?: string }>;
  };
}): Promise<"arm64" | "x64" | ""> {
  const hints = await browser.userAgentData?.getHighEntropyValues([
    "architecture",
  ]);
  if (hints?.architecture === "arm") {
    return "arm64";
  }
  if (hints?.architecture === "x86") {
    return "x64";
  }
  return "";
}
// A link only: the app checks the signature of every update it installs.
async function loadMacRelease(): Promise<ReleaseManifest | null> {
  const response = await fetch(latestPath, { cache: "no-store" });
  if (!response.ok) {
    return null;
  }
  const signed = signedManifest.safeParse(await response.json());
  if (!signed.success) {
    return null;
  }
  const parsed = releaseManifest.safeParse(JSON.parse(signed.data.manifest));
  return parsed.success &&
    (parsed.data.targets["darwin-arm64"] || parsed.data.targets["darwin-x64"])
    ? parsed.data
    : null;
}

export function MacDownload() {
  // Both reads happen once per page; without them the terminal installer
  // remains available.
  const release = useQuery({
    queryKey: ["mac-release"],
    queryFn: loadMacRelease,
    staleTime: Infinity,
  });
  const hint = useQuery({
    queryKey: ["mac-architecture-hint"],
    queryFn: async () =>
      await architectureHint(
        navigator as Parameters<typeof architectureHint>[0]
      ),
    staleTime: Infinity,
  });
  const [choice, setChoice] = useState<"arm64" | "x64" | "" | null>(null);
  return (
    <MacDownloadChoice
      release={release.data ?? null}
      arch={choice ?? hint.data ?? ""}
      setArch={setChoice}
    />
  );
}

export function MacDownloadChoice({
  release,
  arch,
  setArch,
}: {
  release: ReleaseManifest | null;
  arch: "arm64" | "x64" | "";
  setArch: (arch: "arm64" | "x64" | "") => void;
}) {
  const processorId = useId();
  if (!release) {
    return null;
  }
  const archive = arch ? release.targets[`darwin-${arch}`] : undefined;
  return (
    <div className="my-5 grid justify-items-start gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={processorId}>Mac processor</label>
        <Select
          value={arch || "unknown"}
          onValueChange={(value) => {
            setArch(value === "arm64" || value === "x64" ? value : "");
          }}
        >
          <SelectTrigger id={processorId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="unknown">Choose your processor</SelectItem>
            <SelectItem value="arm64">Apple silicon</SelectItem>
            <SelectItem value="x64">Intel</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {archive ? (
        <Button asChild size="lg">
          <a href={downloadPath(release.version, archive.file)} download>
            Download Hither for Mac
          </a>
        </Button>
      ) : (
        <button type="button" disabled>
          Download Hither for Mac
        </button>
      )}
      <p className={finePrint}>
        Find your processor in Apple menu → About This Mac.
      </p>
      <p className={finePrint}>
        Unzip Hither and open Hither.app. If macOS blocks it, open System
        Settings → Privacy &amp; Security → Open Anyway, then confirm Open. This
        alpha is not signed by an identified developer or notarized by Apple.
      </p>
    </div>
  );
}
