import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { platform } from "node:os";
import { delimiter, join } from "node:path";

import { chromeForTestingPath } from "./browser/download";
import { findExistingAutomationBrowser } from "./browser/profiles";
import { confirm } from "./confirm";

type LinuxPackageManager = "apt" | "dnf" | "pacman";

type LinuxFixStepId =
  | "sandbox_packages"
  | "bwrap_apparmor"
  | "chromium_browser"
  | "chromium_fonts"
  | "chromium_apparmor";

interface ProbeResult {
  ok: boolean;
  stderr: string;
}

interface LinuxFixStep {
  id: LinuxFixStepId;
  title: string;
  reason: string;
  commands: string[];
  /** Set when Hither cannot apply the step itself; the person follows this text. */
  manual?: string;
  /** Re-checked after the commands succeed; a failed probe fails the step. */
  verify?: () => ProbeResult;
}

interface LinuxFixPlan {
  platform: NodeJS.Platform;
  supported: boolean;
  packageManager: LinuxPackageManager | null;
  appArmorRestrictsUserns: boolean;
  steps: LinuxFixStep[];
}

export interface LinuxFixProbes {
  platform?: NodeJS.Platform;
  hasCommand?: (name: string) => boolean;
  readText?: (path: string) => string | null;
  fileExists?: (path: string) => boolean;
  probeBwrap?: () => ProbeResult;
  findBrowser?: () => Promise<string | null>;
  chromeForTesting?: string | null;
  hasFonts?: () => boolean;
}

interface LinuxFixRunResult {
  id: LinuxFixStepId;
  title: string;
  status: "ok" | "failed" | "manual";
  output?: string;
}

interface ApplyLinuxFixOutcome {
  applied: boolean;
  dryRun: boolean;
  cancelled: boolean;
  results: LinuxFixRunResult[];
}

type RunCommand = (command: string) => Promise<{ ok: boolean; output: string }>;

const BWRAP_APPARMOR_PATH = "/etc/apparmor.d/bwrap";
const CHROMIUM_APPARMOR_PATH = "/etc/apparmor.d/hither-chromium";
const APPARMOR_USERNS_SYSCTL =
  "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

function bwrapAppArmorProfile(): string {
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    "profile bwrap /usr/bin/bwrap flags=(unconfined) {",
    "  userns,",
    "  include if exists <local/bwrap>",
    "}",
    "",
  ].join("\n");
}

function chromiumAppArmorProfile(binaryPath: string): string {
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile hither-chromium "${binaryPath}" flags=(unconfined) {`,
    "  userns,",
    "}",
    "",
  ].join("\n");
}

export function commandExists(
  name: string,
  pathEnv = process.env.PATH ?? ""
): boolean {
  for (const directory of pathEnv.split(delimiter)) {
    if (directory && existsSync(join(directory, name))) {
      return true;
    }
  }
  return false;
}

function readOptionalText(path: string): string | null {
  try {
    return readFileSync(path, "utf-8").trim();
  } catch {
    return null;
  }
}

export function defaultBwrapProbe(): ProbeResult {
  const probe = spawnSync(
    "bwrap",
    ["--unshare-net", "--ro-bind", "/", "/", "true"],
    { encoding: "utf-8", timeout: 10_000 }
  );
  return {
    ok: probe.status === 0,
    stderr: (probe.stderr || probe.error?.message || "").trim(),
  };
}

export function defaultHasFonts(): boolean {
  if (commandExists("fc-list")) {
    const result = spawnSync("fc-list", [], {
      encoding: "utf-8",
      timeout: 5000,
    });
    if (result.status === 0) {
      return result.stdout.trim().length > 0;
    }
  }
  for (const folder of ["/usr/share/fonts", "/usr/local/share/fonts"]) {
    try {
      if (readdirSync(folder).length > 0) {
        return true;
      }
    } catch {
      /* Folder absent. */
    }
  }
  return false;
}

function detectPackageManager(
  hasCommand: (name: string) => boolean
): LinuxPackageManager | null {
  if (hasCommand("apt-get")) {
    return "apt";
  }
  if (hasCommand("dnf")) {
    return "dnf";
  }
  if (hasCommand("pacman")) {
    return "pacman";
  }
  return null;
}

function packageStep(
  base: Omit<LinuxFixStep, "commands" | "manual">,
  manager: LinuxPackageManager | null,
  packages: Record<LinuxPackageManager, string[]>
): LinuxFixStep {
  if (manager === "apt") {
    return {
      ...base,
      commands: [
        "sudo apt-get update",
        `sudo apt-get install -y ${packages.apt.join(" ")}`,
      ],
    };
  }
  if (manager === "dnf") {
    return {
      ...base,
      commands: [`sudo dnf install -y ${packages.dnf.join(" ")}`],
    };
  }
  if (manager === "pacman") {
    return {
      ...base,
      commands: [`sudo pacman -Sy --noconfirm ${packages.pacman.join(" ")}`],
    };
  }
  return {
    ...base,
    commands: [],
    manual: `No supported package manager found. Install with your distribution's package manager: ${packages.apt.join(", ")}.`,
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function writeAppArmorCommands(profilePath: string, content: string): string[] {
  return [
    `printf '%s' ${shellQuote(content)} | sudo tee ${shellQuote(profilePath)} >/dev/null`,
    `sudo apparmor_parser -r ${shellQuote(profilePath)}`,
  ];
}

function sandboxPackageStep(
  hasCommand: (name: string) => boolean,
  manager: LinuxPackageManager | null
): LinuxFixStep | null {
  const missing: string[] = [];
  if (!hasCommand("bwrap")) {
    missing.push("bubblewrap");
  }
  if (!hasCommand("socat")) {
    missing.push("socat");
  }
  if (!hasCommand("rg")) {
    missing.push("ripgrep");
  }
  if (missing.length === 0) {
    return null;
  }
  return packageStep(
    {
      id: "sandbox_packages",
      title: "Install Terminal sandbox dependencies",
      reason: `Missing required sandbox tool(s): ${missing.join(", ")}.`,
    },
    manager,
    { apt: missing, dnf: missing, pacman: missing }
  );
}

function bwrapAppArmorStep(
  hasCommand: (name: string) => boolean,
  appArmorRestrictsUserns: boolean,
  readText: (path: string) => string | null,
  probeBwrap: () => ProbeResult
): LinuxFixStep | null {
  if (!appArmorRestrictsUserns) {
    return null;
  }
  const bwrapInstalled = hasCommand("bwrap");
  if (bwrapInstalled && probeBwrap().ok) {
    return null;
  }
  const base = {
    id: "bwrap_apparmor" as const,
    title: "Allow bubblewrap user namespaces in AppArmor",
    verify: probeBwrap,
  };
  const content = bwrapAppArmorProfile();
  const existing = readText(BWRAP_APPARMOR_PATH);
  if (existing === null) {
    return {
      ...base,
      reason:
        "Ubuntu 24.04+ restricts unprivileged user namespaces; /usr/bin/bwrap needs an AppArmor profile with userns.",
      commands: writeAppArmorCommands(BWRAP_APPARMOR_PATH, content),
    };
  }
  if (existing === content.trim()) {
    return {
      ...base,
      reason: `${BWRAP_APPARMOR_PATH} is in place but bubblewrap is still blocked; reload it.`,
      commands: [`sudo apparmor_parser -r ${shellQuote(BWRAP_APPARMOR_PATH)}`],
    };
  }
  return {
    ...base,
    reason: `${BWRAP_APPARMOR_PATH} already exists with other content, so Hither leaves it unchanged.`,
    commands: [],
    manual: `Add "userns," inside the bwrap profile in ${BWRAP_APPARMOR_PATH}, then run: sudo apparmor_parser -r ${BWRAP_APPARMOR_PATH}`,
  };
}

function chromiumPackages(
  readText: (path: string) => string | null
): Record<LinuxPackageManager, string[]> {
  const osRelease = readText("/etc/os-release") ?? "";
  const ubuntu = /^ID="?ubuntu"?$/m.test(osRelease);
  return {
    apt: [ubuntu ? "chromium-browser" : "chromium"],
    dnf: ["chromium"],
    pacman: ["chromium"],
  };
}

function chromiumBrowserStep(
  browserPath: string | null,
  manager: LinuxPackageManager | null,
  readText: (path: string) => string | null
): LinuxFixStep | null {
  if (browserPath) {
    return null;
  }
  return packageStep(
    {
      id: "chromium_browser",
      title: "Install Chromium for browser automation",
      reason:
        "No Chrome or Chromium was found, and Chrome for Testing has no build for this CPU.",
    },
    manager,
    chromiumPackages(readText)
  );
}

function chromiumFontsStep(
  hasFonts: boolean,
  manager: LinuxPackageManager | null
): LinuxFixStep | null {
  if (hasFonts) {
    return null;
  }
  return packageStep(
    {
      id: "chromium_fonts",
      title: "Install baseline fonts for headless Chromium",
      reason:
        "No system fonts were detected; headless Chromium needs fonts to render pages cleanly.",
    },
    manager,
    {
      apt: ["fonts-liberation", "fonts-dejavu-core"],
      dnf: ["liberation-fonts", "dejavu-sans-fonts"],
      pacman: ["ttf-liberation", "ttf-dejavu"],
    }
  );
}

function chromiumAppArmorStep(
  browserPath: string | null,
  ownBrowser: boolean,
  appArmorRestrictsUserns: boolean,
  readText: (path: string) => string | null,
  fileExists: (path: string) => boolean
): LinuxFixStep | null {
  if (
    !appArmorRestrictsUserns ||
    !browserPath ||
    browserPath.startsWith("/snap/")
  ) {
    return null;
  }
  const content = chromiumAppArmorProfile(browserPath);
  if (readText(CHROMIUM_APPARMOR_PATH) === content.trim()) {
    return null;
  }
  // Distro profiles cover system browsers, never Hither's own Chrome for Testing.
  if (
    !ownBrowser &&
    (fileExists("/etc/apparmor.d/chrome") ||
      fileExists("/etc/apparmor.d/chromium"))
  ) {
    return null;
  }
  return {
    id: "chromium_apparmor",
    title: "Allow Chromium user namespaces in AppArmor",
    reason: `AppArmor userns restriction is active and ${browserPath} has no AppArmor userns profile.`,
    commands: writeAppArmorCommands(CHROMIUM_APPARMOR_PATH, content),
  };
}

function withDefaultProbes(
  probes: LinuxFixProbes
): Required<Omit<LinuxFixProbes, "platform">> {
  return {
    hasCommand: probes.hasCommand ?? commandExists,
    readText: probes.readText ?? readOptionalText,
    fileExists: probes.fileExists ?? existsSync,
    probeBwrap: probes.probeBwrap ?? defaultBwrapProbe,
    findBrowser: probes.findBrowser ?? findExistingAutomationBrowser,
    hasFonts: probes.hasFonts ?? defaultHasFonts,
    chromeForTesting:
      probes.chromeForTesting === undefined
        ? (chromeForTestingPath("linux") ?? null)
        : probes.chromeForTesting,
  };
}

export async function planLinuxFixes(
  probes: LinuxFixProbes = {}
): Promise<LinuxFixPlan> {
  const os = probes.platform ?? platform();
  if (os !== "linux") {
    return {
      platform: os,
      supported: false,
      packageManager: null,
      appArmorRestrictsUserns: false,
      steps: [],
    };
  }
  const {
    hasCommand,
    readText,
    fileExists,
    probeBwrap,
    findBrowser,
    hasFonts,
    chromeForTesting,
  } = withDefaultProbes(probes);

  const packageManager = detectPackageManager(hasCommand);
  const appArmorRestrictsUserns = readText(APPARMOR_USERNS_SYSCTL) === "1";
  // Hither downloads Chrome for Testing on first use where a build exists.
  const browserPath = (await findBrowser()) ?? chromeForTesting;

  const candidates = [
    sandboxPackageStep(hasCommand, packageManager),
    bwrapAppArmorStep(
      hasCommand,
      appArmorRestrictsUserns,
      readText,
      probeBwrap
    ),
    chromiumBrowserStep(browserPath, packageManager, readText),
    chromiumFontsStep(hasFonts(), packageManager),
    chromiumAppArmorStep(
      browserPath,
      browserPath !== null && browserPath === chromeForTesting,
      appArmorRestrictsUserns,
      readText,
      fileExists
    ),
  ];
  return {
    platform: os,
    supported: true,
    packageManager,
    appArmorRestrictsUserns,
    steps: candidates.filter((step): step is LinuxFixStep => step !== null),
  };
}

export function formatLinuxFixPlan(plan: LinuxFixPlan): string {
  if (!plan.supported) {
    return `Linux fixer only applies on Linux (current platform: ${plan.platform}).`;
  }
  if (plan.steps.length === 0) {
    return "No Linux sandbox or browser fixes are needed.";
  }
  const lines = [
    `Linux remediation plan (${plan.steps.length} step${plan.steps.length === 1 ? "" : "s"}):`,
    "",
  ];
  for (const [index, step] of plan.steps.entries()) {
    lines.push(`${index + 1}. ${step.title}`, `   Why: ${step.reason}`);
    for (const command of step.commands) {
      lines.push(`   $ ${command}`);
    }
    if (step.manual) {
      lines.push(`   By hand: ${step.manual}`);
    }
  }
  return lines.join("\n");
}

export function formatLinuxFixResults(outcome: ApplyLinuxFixOutcome): string {
  const tags = { ok: "[DONE]", failed: "[FAIL]", manual: "[TODO]" };
  return outcome.results
    .map((result) => {
      const line = `${tags[result.status]} ${result.title}`;
      return result.output ? `${line}\n       ${result.output}` : line;
    })
    .join("\n");
}

// Share the terminal so sudo can prompt and package managers show progress
// (stdout goes to stderr to keep --json clean). Never time out: killing apt
// or dpkg mid-install can break the system.
async function runShellCommand(
  command: string
): Promise<{ ok: boolean; output: string }> {
  return await new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { stdio: [0, 2, 2] });
    child.once("error", (error) => {
      resolve({ ok: false, output: error.message });
    });
    child.once("exit", (code, signal) => {
      resolve(
        code === 0
          ? { ok: true, output: "" }
          : {
              ok: false,
              output: `"${command}" exited with ${signal ?? `code ${code}`}.`,
            }
      );
    });
  });
}

export async function applyLinuxFixes(
  plan: LinuxFixPlan,
  options?: {
    dryRun?: boolean;
    approve?: (prompt: string) => Promise<boolean>;
    runCommand?: RunCommand;
  }
): Promise<ApplyLinuxFixOutcome> {
  const dryRun = Boolean(options?.dryRun);
  if (!plan.supported || plan.steps.length === 0 || dryRun) {
    return { applied: false, dryRun, cancelled: false, results: [] };
  }
  const approve = options?.approve ?? confirm;
  const accepted = await approve(
    `Run ${plan.steps.length} Linux remediation step(s)? Steps marked with sudo may prompt for your administrator password.`
  );
  if (!accepted) {
    return { applied: false, dryRun: false, cancelled: true, results: [] };
  }
  return await runPlanSteps(plan.steps, options?.runCommand ?? runShellCommand);
}

async function runPlanSteps(
  steps: LinuxFixStep[],
  run: RunCommand
): Promise<ApplyLinuxFixOutcome> {
  const results: LinuxFixRunResult[] = [];
  for (const step of steps) {
    const outcome = await executeStep(step, run);
    results.push(outcome);
    if (outcome.status === "failed") {
      return { applied: false, dryRun: false, cancelled: false, results };
    }
  }
  const applied = results.every((result) => result.status === "ok");
  return { applied, dryRun: false, cancelled: false, results };
}

async function executeStep(
  step: LinuxFixStep,
  run: RunCommand
): Promise<LinuxFixRunResult> {
  const { id, title } = step;
  if (step.manual) {
    return { id, title, status: "manual", output: step.manual };
  }
  for (const command of step.commands) {
    const result = await run(command);
    if (!result.ok) {
      return { id, title, status: "failed", output: result.output };
    }
  }
  const check = step.verify?.();
  if (check && !check.ok) {
    return {
      id,
      title,
      status: "failed",
      output: `Commands ran, but the check still fails: ${check.stderr || "blocked"}.`,
    };
  }
  return { id, title, status: "ok" };
}
