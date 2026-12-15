import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { installAppEntry } from "./app-entry";
import { helperBundleIdentifier } from "./bundle-info";
import { compiled, currentExecutable, installRoot } from "./release";
import { stateDir } from "./state";

export const xmlEscape = (value: string) =>
  value.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[char]!
  );

const execFileAsync = promisify(execFile);

async function command(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, { windowsHide: true });
  return stdout.trim();
}

export function serviceIdentifiers(
  targetStateDir = stateDir,
  home = homedir()
) {
  const suffix =
    targetStateDir === join(home, ".hither")
      ? ""
      : `-${createHash("sha256").update(targetStateDir).digest("hex").slice(0, 12)}`;
  return {
    suffix,
    label: `dev.hither.daemon${suffix}`,
    unit: `hither${suffix}.service`,
    task: `hither${suffix}`,
  };
}

/**
 * What a service starts. An installed release runs through `current`, so an
 * update or rollback only moves that pointer; a Mac bundle runs in place; a
 * source checkout runs its entry script with the runtime that started it.
 */
function helperCommand(): { executable: string; args: string[] } {
  if (!compiled) {
    return {
      executable: process.execPath,
      args: [resolve(process.argv[1] ?? "")],
    };
  }
  const root = installRoot();
  return {
    executable: root ? currentExecutable(root) : process.execPath,
    args: [],
  };
}

const macServiceFile = () =>
  join(
    homedir(),
    "Library/LaunchAgents",
    `${serviceIdentifiers().label}.plist`
  );

/** The Hither.app the Mac service starts now, if it has one. */
export async function macServiceBundle(): Promise<string | null> {
  if (platform() !== "darwin" || !existsSync(macServiceFile())) {
    return null;
  }
  const executable = await command("/usr/bin/plutil", [
    "-extract",
    "ProgramArguments.0",
    "raw",
    "-o",
    "-",
    macServiceFile(),
  ]).catch(() => "");
  const end = executable.indexOf(".app/Contents/");
  return end === -1 ? null : executable.slice(0, end + ".app".length);
}

/** Ends an updater left from an earlier swap, which would restore its backup. */
export async function stopMacUpdater(): Promise<void> {
  await command("launchctl", [
    "bootout",
    `gui/${process.getuid!()}/dev.hither.updater${serviceIdentifiers().suffix}`,
  ]).catch(() => {
    /* No updater is loaded. */
  });
}

// launchd refuses a label while its previous process is still exiting.
async function bootstrapMacService(file: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await command("launchctl", [
        "bootstrap",
        `gui/${process.getuid!()}`,
        file,
      ]);
      return;
    } catch (error) {
      if (attempt === 10) {
        throw error;
      }
      await delay(500);
    }
  }
}

export async function serviceInstall(macExecutable?: string): Promise<void> {
  const helper = helperCommand();
  const { executable } = helper;
  const args = [...helper.args, "run"];
  const { suffix, label, unit } = serviceIdentifiers();
  if (platform() === "darwin") {
    const file = macServiceFile();
    await mkdir(dirname(file), { recursive: true });
    const xml = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>AssociatedBundleIdentifiers</key><array><string>${helperBundleIdentifier}</string></array><key>EnvironmentVariables</key><dict><key>HITHER_SERVICE_MANAGED</key><string>1</string><key>HITHER_STATE_DIR</key><string>${xmlEscape(stateDir)}</string></dict><key>ProgramArguments</key><array><string>${xmlEscape(macExecutable ?? executable)}</string><string>${args.map((arg) => xmlEscape(arg)).join("</string><string>")}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>StandardOutPath</key><string>${xmlEscape(join(stateDir, "daemon.log"))}</string><key>StandardErrorPath</key><string>${xmlEscape(join(stateDir, "daemon-error.log"))}</string></dict></plist>`;
    if (existsSync(file)) {
      try {
        await command("launchctl", [
          "bootout",
          `gui/${process.getuid!()}`,
          file,
        ]);
      } catch {
        /* Not loaded yet. */
      }
    }
    await writeFile(file, xml);
    await bootstrapMacService(file);
  } else if (platform() === "linux") {
    const directory = join(homedir(), ".config/systemd/user");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, unit),
      `[Unit]\nDescription=Hither computer helper\n[Service]\nEnvironment=HITHER_SERVICE_MANAGED=1\nEnvironment=HITHER_STATE_DIR=${JSON.stringify(stateDir)}\nExecStart=${JSON.stringify(executable)} ${args.map((arg) => JSON.stringify(arg)).join(" ")}\nRestart=on-failure\nRestartSec=3\n[Install]\nWantedBy=default.target\n`
    );
    await command("systemctl", ["--user", "daemon-reload"]);
    await command("systemctl", ["--user", "enable", "--now", unit]);
    await command("systemctl", ["--user", "restart", unit]);
    try {
      await command("loginctl", [
        "enable-linger",
        process.env.USER ?? (await command("id", ["-un"])),
      ]);
    } catch {
      console.warn(
        "Service installed, but user lingering could not be enabled. Run: loginctl enable-linger $(id -un)"
      );
    }
  } else if (platform() === "win32") {
    await installWindowsService(executable, args, suffix);
  } else {
    throw new Error("service_install_unsupported_platform");
  }
  // One app entry per person: a separate state directory never takes it over.
  if (!suffix) {
    await installAppEntry();
  }
}

const powershellLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

async function installWindowsService(
  executable: string,
  args: string[],
  suffix: string
): Promise<void> {
  const user = await command("whoami", []);
  const task = `hither${suffix}`;
  const file = join(stateDir, "hither-task.xml");
  const runner = join(stateDir, "hither-service.ps1");
  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  await mkdir(stateDir, { recursive: true });
  const script = [
    "$ErrorActionPreference = 'Continue'",
    "$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'",
    "$global:LASTEXITCODE = 1",
    "$env:HITHER_SERVICE_MANAGED = '1'",
    `$env:HITHER_STATE_DIR = ${powershellLiteral(stateDir)}`,
    "while ($true) {",
    `& ${[executable, ...args].map(powershellLiteral).join(" ")} >> ${powershellLiteral(join(stateDir, "daemon.log"))} 2>> ${powershellLiteral(join(stateDir, "daemon-error.log"))}`,
    "if ($LASTEXITCODE -eq 0) { break }",
    "Start-Sleep -Seconds 3",
    "}",
    "",
  ].join("\r\n");
  const xml = `<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>Hither computer connection</Description></RegistrationInfo><Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xmlEscape(user)}</UserId></LogonTrigger></Triggers><Principals><Principal id="Author"><UserId>${xmlEscape(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Enabled>true</Enabled><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings><Actions Context="Author"><Exec><Command>${xmlEscape(powershell)}</Command><Arguments>-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File &quot;${xmlEscape(runner)}&quot;</Arguments><WorkingDirectory>${xmlEscape(homedir())}</WorkingDirectory></Exec></Actions></Task>`;
  try {
    await command("schtasks", ["/End", "/TN", task]);
  } catch {
    // A first install has no running task to stop.
  }
  await waitForWindowsTaskStop(powershell, task);
  // Windows PowerShell 5.1 needs a BOM to read non-ASCII paths as UTF-8.
  await writeFile(runner, `\uFEFF${script}`);
  // schtasks reads task XML as UTF-16; keep the declaration and bytes aligned.
  await writeFile(file, `\uFEFF${xml}`, "utf16le");
  await command("schtasks", ["/Create", "/TN", task, "/XML", file, "/F"]);
  await command("schtasks", ["/Run", "/TN", task]);
}

async function waitForWindowsTaskStop(powershell: string, task: string) {
  const name = powershellLiteral(task);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$deadline = (Get-Date).AddSeconds(15)",
    `while ((Get-ScheduledTask -TaskName ${name} -ErrorAction SilentlyContinue).State -eq 'Running') {`,
    "  if ((Get-Date) -gt $deadline) { throw 'Previous helper task did not stop.' }",
    "  Start-Sleep -Milliseconds 100",
    "}",
  ].join("\n");
  await command(powershell, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
}
