import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isSea } from "node:sea";
import { promisify } from "node:util";

import { bundleInfo } from "./bundle-info";

export const helperBundleIdentifier = "computer.hither.helper";
const execute = promisify(execFile);

async function copyChanged(source: string, target: string): Promise<void> {
  const content = await readFile(source);
  if (existsSync(target) && content.equals(await readFile(target))) {
    return;
  }
  // Rename avoids overwriting a running executable on Unix.
  await copyFile(source, `${target}.tmp`);
  await chmod(`${target}.tmp`, 0o755);
  await rename(`${target}.tmp`, target);
}

async function macBundle(
  root: string,
  source: string,
  identifier: string,
  icon: string,
  script?: string
): Promise<string> {
  const contents = join(root, "Contents");
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await mkdir(join(contents, "Resources"), { recursive: true });
  const executable = join(contents, "MacOS/Hither");
  await copyChanged(source, executable);
  if (script) {
    await copyChanged(script, join(contents, "Resources/hither-daemon.mjs"));
  }
  if (existsSync(icon)) {
    await copyFile(icon, join(contents, "Resources/AppIcon.icns"));
  }
  await writeFile(join(contents, "Info.plist"), bundleInfo({ identifier }));
  await execute("/usr/bin/codesign", ["--force", "--sign", "-", root]);
  return executable;
}

export function helperScript(executable: string): string {
  if (executable.endsWith("Hither.app/Contents/MacOS/Hither")) {
    return join(dirname(executable), "../Resources/hither-daemon.mjs");
  }
  return resolve(process.argv[1] ?? "");
}

export async function prepareHelperRuntime(): Promise<string> {
  if (
    ["hither", "hither.exe"].includes(basename(process.execPath)) ||
    process.execPath.endsWith("Hither.app/Contents/MacOS/Hither")
  ) {
    return process.execPath;
  }
  const script = isSea() ? undefined : resolve(process.argv[1] ?? "");
  const directory = dirname(script ?? process.execPath);
  if (process.platform === "darwin") {
    // The installer places the app icon beside the helper; it is cosmetic.
    const icon = join(directory, "AppIcon.icns");
    const executable = await macBundle(
      join(directory, "Hither.app"),
      process.execPath,
      helperBundleIdentifier,
      icon,
      script
    );
    const tray = join(directory, "tray/hither-tray");
    if (existsSync(tray)) {
      await macBundle(
        join(directory, "Hither.app/Contents/Resources/tray/Hither.app"),
        tray,
        "computer.hither.tray",
        icon
      );
      await execute("/usr/bin/codesign", [
        "--force",
        "--sign",
        "-",
        join(directory, "Hither.app"),
      ]);
    }
    await execute(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-f", join(directory, "Hither.app")]
    );
    return executable;
  }
  // A content-addressed directory avoids replacing a locked Windows image.
  const digest = createHash("sha256")
    .update(await readFile(process.execPath))
    .digest("hex")
    .slice(0, 16);
  const target = join(directory, "runtime", `hither-${digest}`);
  await mkdir(target, { recursive: true });
  const executable = join(
    target,
    process.platform === "win32" ? "hither.exe" : "hither"
  );
  await copyChanged(process.execPath, executable);
  return executable;
}
