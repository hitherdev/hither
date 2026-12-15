import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { currentExecutable, installRoot } from "./release";

const execute = promisify(execFile);

/** Desktop Entry quoting: the string escape applies on top of Exec's own. */
function desktopQuote(value: string) {
  const exec = value
    .replaceAll("%", "%%")
    .replaceAll(/["`$\\]/g, (character) => `\\${character}`);
  return `"${exec.replaceAll("\\", "\\\\")}"`;
}

export function linuxDesktopEntry(executable: string, icon: string) {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Hither",
    `Exec=${desktopQuote(executable)} open %u`,
    `Icon=${icon.replaceAll("\\", "\\\\")}`,
    "Terminal=false",
    "Categories=Utility;",
    "MimeType=x-scheme-handler/hither;",
    "",
  ].join("\n");
}

async function installLinuxEntry(executable: string, icon: string) {
  const directory = join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
    "applications"
  );
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "hither.desktop"),
    linuxDesktopEntry(executable, icon)
  );
  await execute("xdg-mime", [
    "default",
    "hither.desktop",
    "x-scheme-handler/hither",
  ]);
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * hither.exe is a console program; conhost's headless mode opens it without a
 * console window. The link stays one argument, which the helper checks.
 */
export function windowsEntryScript(executable: string, icon: string) {
  const host = `$env:SystemRoot\\System32\\conhost.exe`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$hostPath = "${host}"`,
    `$helper = ${literal(executable)}`,
    "$key = 'HKCU:\\Software\\Classes\\hither'",
    'New-Item -Force "$key\\shell\\open\\command" | Out-Null',
    "Set-Item $key 'URL:Hither'",
    "Set-ItemProperty $key 'URL Protocol' ''",
    `$command = '"' + $hostPath + '" --headless "' + $helper + '" open "%1"'`,
    'Set-Item "$key\\shell\\open\\command" $command',
    "$programs = [Environment]::GetFolderPath('Programs')",
    "$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $programs 'Hither.lnk'))",
    "$shortcut.TargetPath = $hostPath",
    `$shortcut.Arguments = '--headless "' + $helper + '" open'`,
    `$shortcut.IconLocation = ${literal(icon)}`,
    "$shortcut.Save()",
  ].join("\n");
}

async function installWindowsEntry(executable: string, icon: string) {
  await execute(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      windowsEntryScript(executable, icon),
    ],
    { windowsHide: true }
  );
}

/**
 * Puts Hither in the app menu and lets it answer hither:// links. The paths
 * go through `current`, so updates keep them. A Mac bundle declares both
 * itself. Nothing depends on this: a server has no app menu.
 */
export async function installAppEntry(): Promise<void> {
  const root = installRoot();
  if (!root) {
    return;
  }
  const executable = currentExecutable(root);
  const folder = dirname(executable);
  try {
    await (process.platform === "win32"
      ? installWindowsEntry(executable, join(folder, "hither.ico"))
      : installLinuxEntry(executable, join(folder, "hither.png")));
  } catch (error) {
    console.warn(
      `Hither is installed, but Open in Hither links may not work: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
