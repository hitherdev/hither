import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { archivePath, macRelease } from "../../src/shared/mac-release";
import type { MacRelease } from "../../src/shared/mac-release";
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
async function loadMacRelease(): Promise<MacRelease | null> {
  const response = await fetch("/checksums.json", { cache: "no-store" });
  if (!response.ok) {
    return null;
  }
  const json: unknown = await response.json();
  const parsed = macRelease.safeParse((json as { mac?: unknown }).mac);
  return parsed.success ? parsed.data : null;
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
  release: MacRelease | null;
  arch: "arm64" | "x64" | "";
  setArch: (arch: "arm64" | "x64" | "") => void;
}) {
  const processorId = useId();
  if (!release) {
    return null;
  }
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
      {arch ? (
        <Button asChild size="lg">
          <a href={archivePath(release.version, arch)} download>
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
