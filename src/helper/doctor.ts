import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { chromeForTestingPath } from "./browser/download";
import { browserHeadless } from "./browser/headless";
import { findExistingAutomationBrowser } from "./browser/profiles";
import {
  applyLinuxFixes,
  commandExists,
  defaultBwrapProbe,
  defaultHasFonts,
  formatLinuxFixPlan,
  formatLinuxFixResults,
  planLinuxFixes,
} from "./linux-fix";
import type { LinuxFixProbes } from "./linux-fix";
import { HelperStoppedError, contactHelper } from "./local-control";
import type { LocalOutput } from "./local-protocol";
import { machineStatus } from "./local-state";
import { privacyStatus } from "./privacy";
import { serviceIdentifiers } from "./service";
import { baseUrl, stateDir } from "./state";
import type { Config } from "./state";

const execute = promisify(execFile);

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  next?: string;
}

export interface DoctorReport {
  ok: boolean;
  platform: NodeJS.Platform;
  stateDir: string;
  checks: DoctorCheck[];
  summary: Record<CheckStatus, number>;
}

export interface DoctorProbes {
  platform?: NodeJS.Platform;
  stateDir?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  readConfig?: () => Promise<Config | null>;
  readHelperStatus?: () => Promise<LocalOutput<"status">>;
  checkService?: () => Promise<DoctorCheck>;
  checkWorker?: (origin: string) => Promise<DoctorCheck>;
  readPrivacy?: () => Promise<LocalOutput<"privacy.status">>;
  findBrowser?: () => Promise<string | null>;
  linux?: LinuxFixProbes;
}

export async function runDoctor(
  probes: DoctorProbes = {}
): Promise<DoctorReport> {
  const os = probes.platform ?? platform();
  const dir = probes.stateDir ?? stateDir;
  const home = probes.home ?? homedir();
  const env = probes.env ?? process.env;

  const [
    [configCheck, workerCheck],
    helperCheck,
    serviceCheck,
    platformChecks,
  ] = await Promise.all([
    checkConfig(dir, probes.readConfig).then(async ({ check, config }) => {
      const origin = config?.url ?? env.HITHER_URL ?? baseUrl;
      return [check, await resolveWorkerCheck(probes, origin)] as const;
    }),
    checkHelper(probes.readHelperStatus),
    resolveServiceCheck(probes, os, dir, home),
    checkPlatformReadiness(os, env, probes),
  ]);

  const checks = [
    configCheck,
    helperCheck,
    serviceCheck,
    workerCheck,
    ...platformChecks,
  ];
  const summary = summarizeChecks(checks);
  return {
    ok: summary.fail === 0,
    platform: os,
    stateDir: dir,
    checks,
    summary,
  };
}

function summarizeChecks(checks: DoctorCheck[]): Record<CheckStatus, number> {
  const summary: Record<CheckStatus, number> = {
    pass: 0,
    warn: 0,
    fail: 0,
    skip: 0,
  };
  for (const check of checks) {
    summary[check.status]++;
  }
  return summary;
}

async function resolveServiceCheck(
  probes: DoctorProbes,
  os: NodeJS.Platform,
  dir: string,
  home: string
): Promise<DoctorCheck> {
  return probes.checkService
    ? await probes.checkService()
    : await checkBackgroundService(os, dir, home);
}

async function resolveWorkerCheck(
  probes: DoctorProbes,
  origin: string
): Promise<DoctorCheck> {
  return probes.checkWorker
    ? await probes.checkWorker(origin)
    : await checkWorkerReachability(origin);
}

export function formatDoctorReport(report: DoctorReport): string {
  const tags: Record<CheckStatus, string> = {
    pass: "[PASS]",
    warn: "[WARN]",
    fail: "[FAIL]",
    skip: "[SKIP]",
  };
  const lines = [
    `Hither Doctor (${report.platform}, state: ${report.stateDir})`,
    "",
  ];
  for (const check of report.checks) {
    lines.push(`${tags[check.status]} ${check.label}: ${check.detail}`);
    if (check.next) {
      lines.push(`       Next: ${check.next}`);
    }
  }
  lines.push(
    "",
    `Summary: ${report.summary.pass} passed, ${report.summary.warn} warning(s), ${report.summary.fail} failed`
  );
  return lines.join("\n");
}

export async function doctorCommand(args: string[]): Promise<void> {
  const jsonOutput = args.includes("--json");
  const fix = args.includes("--fix");
  const dryRun = args.includes("--dry-run");

  if (fix) {
    await runFixFlow(jsonOutput, dryRun);
    return;
  }
  const report = await runDoctor();
  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatDoctorReport(report));
  }
  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function runFixFlow(jsonOutput: boolean, dryRun: boolean): Promise<void> {
  const plan = await planLinuxFixes();
  const actionable = plan.supported && plan.steps.length > 0;
  // Package installs and sudo need a person at a terminal; print instead of hanging.
  if (dryRun || !actionable || !process.stdin.isTTY) {
    printFixPlan(plan, jsonOutput, dryRun || !actionable);
    return;
  }
  await applyFixPlan(plan, jsonOutput);
}

function printFixPlan(
  plan: Awaited<ReturnType<typeof planLinuxFixes>>,
  jsonOutput: boolean,
  dryRun: boolean
): void {
  if (jsonOutput) {
    console.log(
      JSON.stringify({ plan, applied: false, dryRun: true }, null, 2)
    );
    return;
  }
  console.log(formatLinuxFixPlan(plan));
  if (plan.supported && plan.steps.length > 0) {
    console.log(
      dryRun
        ? "\nDry run only. No changes were made."
        : "\nNo terminal to prompt in. Run the commands above yourself, then run hither doctor."
    );
  }
}

async function applyFixPlan(
  plan: Awaited<ReturnType<typeof planLinuxFixes>>,
  jsonOutput: boolean
): Promise<void> {
  if (!jsonOutput) {
    console.log(formatLinuxFixPlan(plan));
  }
  const outcome = await applyLinuxFixes(plan);
  if (outcome.results.some((entry) => entry.status !== "ok")) {
    process.exitCode = 1;
  }
  if (jsonOutput) {
    console.log(JSON.stringify({ plan, ...outcome }, null, 2));
    return;
  }
  if (outcome.cancelled) {
    console.log("\nCancelled. No changes were made.");
    return;
  }
  console.log(`\n${formatLinuxFixResults(outcome)}`);
  console.log(
    outcome.applied
      ? "\nLinux fixes applied. Run hither doctor to re-check."
      : "\nSome fixes did not finish. Fix the step marked above, then run hither doctor --fix again."
  );
}

async function defaultReadConfig(dir: string): Promise<Config | null> {
  const target = join(dir, "device.json");
  if (!existsSync(target)) {
    return null;
  }
  return JSON.parse(await readFile(target, "utf-8")) as Config;
}

async function checkConfig(
  dir: string,
  reader?: () => Promise<Config | null>
): Promise<{ check: DoctorCheck; config: Config | null }> {
  try {
    const config = reader ? await reader() : await defaultReadConfig(dir);
    if (!config) {
      return {
        config: null,
        check: {
          id: "config",
          label: "Helper state",
          status: "warn",
          detail: `Not paired yet in ${dir}.`,
          next: "Open a setup link from your AI app, or run hither pair CODE.",
        },
      };
    }
    if (!config.deviceId || !config.token || !config.url) {
      return {
        config: null,
        check: {
          id: "config",
          label: "Helper state",
          status: "fail",
          detail: "device.json is missing required fields.",
          next: "Run hither revoke or pair this machine again.",
        },
      };
    }
    return {
      config,
      check: {
        id: "config",
        label: "Helper state",
        status: "pass",
        detail: `Paired as "${config.name}" (${config.deviceId}) for ${config.url}.`,
      },
    };
  } catch (error) {
    return {
      config: null,
      check: {
        id: "config",
        label: "Helper state",
        status: "fail",
        detail: `Cannot read helper config: ${error instanceof Error ? error.message : String(error)}.`,
        next: `Inspect permissions on ${join(dir, "device.json")} or re-pair this machine.`,
      },
    };
  }
}

async function defaultHelperStatus(): Promise<LocalOutput<"status">> {
  try {
    return await contactHelper("status", {});
  } catch (error) {
    if (error instanceof HelperStoppedError) {
      return await machineStatus("stopped");
    }
    throw error;
  }
}

async function checkHelper(
  reader?: () => Promise<LocalOutput<"status">>
): Promise<DoctorCheck> {
  try {
    const status = reader ? await reader() : await defaultHelperStatus();
    if (status.state === "connected") {
      return {
        id: "helper",
        label: "Helper process",
        status: "pass",
        detail: `Connected to ${status.url} (pid ${status.pid ?? "unknown"}).`,
      };
    }
    if (status.state === "unpaired") {
      return {
        id: "helper",
        label: "Helper process",
        status: "warn",
        detail: "Helper is running, waiting for pairing.",
        next: "Run hither pair CODE or open a setup link.",
      };
    }
    if (status.state === "update_required") {
      return {
        id: "helper",
        label: "Helper process",
        status: "warn",
        detail: "Helper needs an update to keep connecting.",
        next: "Run the setup command again or restart Hither when idle.",
      };
    }
    return {
      id: "helper",
      label: "Helper process",
      status: status.state === "connecting" ? "warn" : "fail",
      detail: `Helper state is ${status.state}.`,
      next:
        status.state === "stopped"
          ? "Start the service with hither service install, or run hither run."
          : "Check network connectivity and run hither status.",
    };
  } catch (error) {
    return {
      id: "helper",
      label: "Helper process",
      status: "fail",
      detail: `Could not query helper status: ${error instanceof Error ? error.message : String(error)}.`,
      next: "Run hither status to inspect local control.",
    };
  }
}

async function checkBackgroundService(
  os: NodeJS.Platform,
  dir: string,
  home: string
): Promise<DoctorCheck> {
  const ids = serviceIdentifiers(dir, home);
  if (os === "darwin") {
    return await checkMacService(home, ids.label);
  }
  if (os === "linux") {
    return await checkLinuxService(home, ids.unit);
  }
  if (os === "win32") {
    return await checkWindowsService(dir, ids.task);
  }
  return {
    id: "service",
    label: "Background service",
    status: "skip",
    detail: `No managed background service on ${os}.`,
  };
}

async function checkMacService(
  home: string,
  label: string
): Promise<DoctorCheck> {
  const plist = join(home, "Library/LaunchAgents", `${label}.plist`);
  if (!existsSync(plist)) {
    return {
      id: "service",
      label: "Background service",
      status: "warn",
      detail: `LaunchAgent ${label} is not installed.`,
      next: "Run hither service install to keep Hither running in the background.",
    };
  }
  const loaded = await execOk("launchctl", [
    "print",
    `gui/${process.getuid?.() ?? 0}/${label}`,
  ]);
  return loaded
    ? {
        id: "service",
        label: "Background service",
        status: "pass",
        detail: `LaunchAgent ${label} is installed and loaded.`,
      }
    : {
        id: "service",
        label: "Background service",
        status: "warn",
        detail: `LaunchAgent ${label} exists on disk but is not loaded.`,
        next: "Run hither service install to reload the LaunchAgent.",
      };
}

async function checkLinuxService(
  home: string,
  unit: string
): Promise<DoctorCheck> {
  const unitFile = join(home, ".config/systemd/user", unit);
  if (!existsSync(unitFile)) {
    return {
      id: "service",
      label: "Background service",
      status: "warn",
      detail: `systemd user unit ${unit} is not installed.`,
      next: "Run hither service install to install the systemd user service.",
    };
  }
  const active = await execOk("systemctl", ["--user", "is-active", unit]);
  return active
    ? {
        id: "service",
        label: "Background service",
        status: "pass",
        detail: `systemd user unit ${unit} is active.`,
      }
    : {
        id: "service",
        label: "Background service",
        status: "warn",
        detail: `systemd user unit ${unit} is installed but not active.`,
        next: `Run systemctl --user restart ${unit} or hither service install.`,
      };
}

async function checkWindowsService(
  dir: string,
  task: string
): Promise<DoctorCheck> {
  const runner = join(dir, "hither-service.ps1");
  if (!existsSync(runner)) {
    return {
      id: "service",
      label: "Background service",
      status: "warn",
      detail: `Scheduled task ${task} is not installed.`,
      next: "Run hither service install to register the Windows background task.",
    };
  }
  const active = await execOk("schtasks", ["/Query", "/TN", task]);
  return active
    ? {
        id: "service",
        label: "Background service",
        status: "pass",
        detail: `Windows scheduled task ${task} is registered.`,
      }
    : {
        id: "service",
        label: "Background service",
        status: "warn",
        detail: `Service script exists, but scheduled task ${task} was not found.`,
        next: "Run hither service install to register the task.",
      };
}

async function execOk(file: string, args: string[]): Promise<boolean> {
  try {
    await execute(file, args, { timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function checkWorkerReachability(origin: string): Promise<DoctorCheck> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return {
      id: "worker",
      label: "Worker reachability",
      status: "fail",
      detail: `Configured URL "${origin}" is not a valid URL.`,
      next: "Check HITHER_URL or re-pair this machine.",
    };
  }
  const healthUrl = new URL("/health", parsed).toString();
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1";
  try {
    const response = await fetch(healthUrl, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return {
        id: "worker",
        label: "Worker reachability",
        status: "fail",
        detail: `${healthUrl} responded HTTP ${response.status}.`,
        next: "Check service availability or verify HITHER_URL.",
      };
    }
    if (parsed.protocol !== "https:" && !isLocal) {
      return {
        id: "worker",
        label: "Worker reachability",
        status: "warn",
        detail: `${healthUrl} is reachable over plain HTTP without TLS.`,
        next: "Use an https:// URL for non-local Hither services.",
      };
    }
    return {
      id: "worker",
      label: "Worker reachability",
      status: "pass",
      detail: `${parsed.origin} responded HTTP ${response.status} (${parsed.protocol === "https:" ? "TLS ok" : "local HTTP"}).`,
    };
  } catch (error) {
    return {
      id: "worker",
      label: "Worker reachability",
      status: "fail",
      detail: `Could not reach ${healthUrl}: ${error instanceof Error ? error.message : String(error)}.`,
      next: "Check internet access, DNS, proxy/TLS certificates, and firewall settings.",
    };
  }
}

async function checkPlatformReadiness(
  os: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  probes: DoctorProbes
): Promise<DoctorCheck[]> {
  if (os === "darwin") {
    return await checkMacReadiness(probes);
  }
  if (os === "linux") {
    return await checkLinuxReadiness(env, probes);
  }
  if (os === "win32") {
    return await checkWindowsReadiness(probes);
  }
  return [];
}

async function checkMacReadiness(probes: DoctorProbes): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const rows = probes.readPrivacy
    ? await probes.readPrivacy()
    : await privacyStatus();
  for (const row of rows) {
    checks.push({
      id: `privacy_${row.permission}`,
      label: `macOS ${row.title}`,
      status:
        row.state === "granted" || row.state === "not_required"
          ? "pass"
          : "warn",
      detail:
        row.state === "granted"
          ? "Granted."
          : row.state === "denied"
            ? "Not granted."
            : row.state === "not_required"
              ? "Not required."
              : "Unknown (desktop tool not installed yet or status unavailable).",
      ...(row.state === "denied"
        ? {
            next: `Open System Settings > Privacy & Security > ${row.title} and enable Hither.`,
          }
        : {}),
    });
  }
  checks.push(await checkBrowserBinary(probes.findBrowser, "darwin", probes));
  return checks;
}

async function checkLinuxReadiness(
  env: NodeJS.ProcessEnv,
  probes: DoctorProbes
): Promise<DoctorCheck[]> {
  const linux = probes.linux ?? {};
  const hasCommand = linux.hasCommand ?? commandExists;
  const probeBwrap = linux.probeBwrap ?? defaultBwrapProbe;
  const hasFonts = linux.hasFonts ?? defaultHasFonts;

  return [
    checkLinuxSandbox(hasCommand, probeBwrap),
    await checkBrowserBinary(
      probes.findBrowser ?? linux.findBrowser,
      "linux",
      probes,
      env
    ),
    hasFonts()
      ? {
          id: "linux_fonts",
          label: "Linux browser fonts",
          status: "pass",
          detail: "System fonts are available for headless Chromium.",
        }
      : {
          id: "linux_fonts",
          label: "Linux browser fonts",
          status: "warn",
          detail:
            "No system fonts detected; headless Chromium pages may render blank glyphs.",
          next: "Run hither doctor --fix to install baseline font packages.",
        },
  ];
}

function checkLinuxSandbox(
  hasCommand: (name: string) => boolean,
  probeBwrap: () => { ok: boolean; stderr: string }
): DoctorCheck {
  const missing = ["bwrap", "socat", "rg"].filter((bin) => !hasCommand(bin));
  if (missing.length > 0) {
    return {
      id: "linux_sandbox",
      label: "Linux Terminal sandbox",
      status: "fail",
      detail: `Missing required binaries: ${missing.join(", ")}.`,
      next: "Run hither doctor --fix to install bubblewrap, socat, and ripgrep.",
    };
  }
  const probe = probeBwrap();
  if (!probe.ok) {
    return {
      id: "linux_sandbox",
      label: "Linux Terminal sandbox",
      status: "fail",
      detail: `bubblewrap user namespace probe failed (${probe.stderr || "blocked"}).`,
      next: "Run hither doctor --fix to install the Ubuntu AppArmor userns profile for /usr/bin/bwrap.",
    };
  }
  return {
    id: "linux_sandbox",
    label: "Linux Terminal sandbox",
    status: "pass",
    detail: "bubblewrap, socat, and ripgrep are ready.",
  };
}

async function checkWindowsReadiness(
  probes: DoctorProbes
): Promise<DoctorCheck[]> {
  return [
    {
      id: "windows_terminal",
      label: "Windows Terminal sandbox",
      status: "warn",
      detail:
        "Sandboxed Terminal is not yet supported on Windows (file tools and full Terminal work).",
    },
    await checkBrowserBinary(probes.findBrowser, "win32", probes),
  ];
}

async function checkBrowserBinary(
  findBrowser: (() => Promise<string | null>) | undefined,
  os: NodeJS.Platform,
  probes: DoctorProbes,
  env: NodeJS.ProcessEnv = process.env
): Promise<DoctorCheck> {
  const browser = findBrowser
    ? await findBrowser()
    : await findExistingAutomationBrowser();
  const modeNote =
    os === "linux"
      ? browserHeadless(os, env)
        ? " (headless mode)"
        : " (graphical session)"
      : "";
  if (browser) {
    return {
      id: "browser",
      label: "Browser readiness",
      status: "pass",
      detail: `Found browser at ${browser}${modeNote}.`,
    };
  }
  const downloadable =
    probes.linux?.chromeForTesting === undefined
      ? chromeForTestingPath(os) !== undefined
      : probes.linux.chromeForTesting !== null;
  if (downloadable) {
    return {
      id: "browser",
      label: "Browser readiness",
      status: "pass",
      detail: `No Chrome or Chromium yet; Hither downloads Chrome for Testing on the first browser call${modeNote}.`,
    };
  }
  return {
    id: "browser",
    label: "Browser readiness",
    status: "warn",
    detail: `No local Chrome or Chromium binary detected${modeNote}.`,
    next:
      os === "linux"
        ? "Run hither doctor --fix to install Chromium, or set HITHER_BROWSER_EXECUTABLE."
        : "Install Chrome, Chromium, or Edge.",
  };
}
