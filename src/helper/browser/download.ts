import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, rename, rm, stat } from "node:fs/promises";
import { arch } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { stateDir } from "../state";

const execute = promisify(execFile);
// Concurrent calls share one installation. A failed one is forgotten so the
// next call starts over. A slow download needs no special reply: the Worker
// hands the agent a jobId after 5 seconds while the helper keeps working.
let installation: Promise<string> | undefined;

export async function downloadBrowser(os: NodeJS.Platform): Promise<string> {
  installation ??= installBrowser(os).catch((error: unknown) => {
    installation = undefined;
    throw error;
  });
  return await installation;
}

/** Where Hither keeps its own Chrome for Testing, or undefined where none exists. */
export function chromeForTestingPath(
  os: NodeJS.Platform,
  cpu = arch()
): string | undefined {
  const target = chromeTarget(os, cpu);
  return target
    ? join(downloadRoot(), "installed", ...target.binary)
    : undefined;
}

/** Hither's already-downloaded Chrome for Testing, without starting a download. */
export async function downloadedBrowser(
  os: NodeJS.Platform
): Promise<string | null> {
  const executable = chromeForTestingPath(os);
  return executable && (await isFile(executable)) ? executable : null;
}

function downloadRoot(): string {
  return join(stateDir, "browser-download");
}

function chromeTarget(
  os: NodeJS.Platform,
  cpu: string
): { name: string; binary: string[] } | undefined {
  const platforms: Record<string, string> = {
    "linux-x64": "linux64",
    "darwin-x64": "mac-x64",
    "darwin-arm64": "mac-arm64",
    "win32-x64": "win64",
  };
  const name = platforms[`${os}-${cpu}`];
  if (!name) {
    return undefined;
  }
  const binary =
    os === "darwin"
      ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
      : os === "win32"
        ? "chrome.exe"
        : "chrome";
  return { name, binary: [`chrome-${name}`, binary] };
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function installBrowser(os: NodeJS.Platform): Promise<string> {
  const target = chromeTarget(os, arch());
  if (!target) {
    throw new Error("browser_download_platform_unsupported");
  }
  const root = downloadRoot();
  const executable = join(root, "installed", ...target.binary);
  if (await isFile(executable)) {
    return executable;
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(root, "download-"));
  try {
    const metadata = await fetch(
      "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json",
      { signal: AbortSignal.timeout(30_000) }
    );
    if (!metadata.ok) {
      throw new Error("browser_download_metadata_failed");
    }
    const manifest = await metadata.json<{
      channels: { Stable: { version: string } };
    }>();
    const { version } = manifest.channels.Stable;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) {
      throw new Error("browser_download_version_invalid");
    }
    const archive = await downloadArchive(staging, version, target.name);
    const unpacked = join(staging, "unpacked");
    await mkdir(unpacked);
    await extractBrowser(os, archive, unpacked);
    await stat(join(unpacked, ...target.binary));
    await rename(unpacked, join(root, "installed"));
    await writeFile(join(root, "version"), version, { mode: 0o600 });
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function downloadArchive(
  staging: string,
  version: string,
  target: string
): Promise<string> {
  const response = await fetch(
    `https://storage.googleapis.com/chrome-for-testing-public/${version}/${target}/chrome-${target}.zip`,
    { signal: AbortSignal.timeout(300_000) }
  );
  if (!response.ok) {
    throw new Error("browser_download_failed");
  }
  const expected = /(?:^|,)\s*md5=([^,]+)/.exec(
    response.headers.get("x-goog-hash") ?? ""
  )?.[1];
  if (!expected || !response.body) {
    throw new Error("browser_download_checksum_missing");
  }
  const hash = createHash("md5");
  const { open } = await import("node:fs/promises");
  const archive = join(staging, "browser.zip");
  const file = await open(archive, "wx", 0o600);
  let size = 0;
  try {
    const reader =
      response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        break;
      }
      size += chunk.length;
      if (size > 1024 * 1024 * 1024) {
        throw new Error("browser_download_too_large");
      }
      hash.update(chunk);
      await file.writeFile(chunk);
    }
  } finally {
    await file.close();
  }
  if (hash.digest("base64") !== expected) {
    throw new Error("browser_download_checksum_mismatch");
  }

  return archive;
}

async function extractBrowser(
  os: NodeJS.Platform,
  archive: string,
  directory: string
): Promise<void> {
  if (os === "win32") {
    await execute("tar", ["-xf", archive, "-C", directory]);
    return;
  }
  for (const [command, args] of [
    ["unzip", ["-q", archive, "-d", directory]],
    ["bsdtar", ["-xf", archive, "-C", directory]],
  ] as const) {
    try {
      await execute(command, [...args]);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
  throw new Error(
    "browser_extractor_missing: install Chrome or Chromium, or set HITHER_BROWSER_EXECUTABLE; automatic installation requires unzip or bsdtar"
  );
}
