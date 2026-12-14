import { helperProtocolVersion } from "../shared/protocol";
import { run } from "./connection";
import { openDeepLink } from "./deep-link";
import { doctorCommand } from "./doctor";
import { enroll, pair } from "./enrollment";
import { localCommand } from "./local-cli";
import { withInteraction } from "./local-interaction";
import { openMacApp } from "./mac-app";
import { applyMacUpdate } from "./mac-update-apply";
import { macBundleRoot, releaseInfo, uiExecutable } from "./release";
import { serviceInstall } from "./service";

function windowSetup() {
  return (
    process.env.HITHER_SETUP_WINDOW === "1" &&
    !process.env.HITHER_NO_TRAY &&
    uiExecutable() !== null
  );
}

const commands = new Map<string, (value: string) => Promise<void>>([
  ["deep-link", openDeepLink],
  [
    "pair",
    async (code) =>
      await withInteraction(async () => await pair(code, windowSetup())),
  ],
  [
    "enroll",
    async (code) =>
      await withInteraction(async () => await enroll(code, windowSetup())),
  ],
  ["update-apply", applyMacUpdate],
  ["run", run],
  [
    "service",
    async (value) => {
      if (value === "install") {
        await serviceInstall();
        return;
      }
      usage();
    },
  ],
  [
    "--version",
    async () => {
      const release = releaseInfo();
      console.log(
        `hither protocol ${helperProtocolVersion}${release ? ` version ${release.version}` : ""}`
      );
    },
  ],
  ["status", async () => await localCommand(["status"])],
  ["open", async () => await localCommand(["open"])],
  ["update", async () => await localCommand(["update"])],
  ["revoke", async () => await localCommand(["revoke"])],
]);

export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.some((arg) => ["--help", "-h", "help"].includes(arg))) {
    usage();
    return;
  }
  const [command] = args;
  if (command && !validArguments(args)) {
    usage(true);
    return;
  }
  // Opening the Mac app runs setup, or shows the running helper's window.
  if (!command && process.platform === "darwin" && macBundleRoot()) {
    await openMacApp();
    return;
  }
  await dispatch(args);
}

async function dispatch(args: string[]): Promise<void> {
  const [command, value] = args;
  if (command === "doctor") {
    return await doctorCommand(args.slice(1));
  }
  if (
    command &&
    [
      "extend",
      "sessions",
      "browser",
      "notifications",
      "desktop",
      "mcp",
      "sharing",
    ].includes(command)
  ) {
    return await localCommand(args);
  }
  const action = command ? commands.get(command) : undefined;
  if (!action) {
    usage();
    return;
  }
  await action(value ?? "");
}

function validDoctorArguments(args: string[]): boolean {
  const allowed = new Set(["--json", "--fix", "--dry-run"]);
  const seen = new Set<string>();
  for (const flag of args.slice(1)) {
    if (!allowed.has(flag) || seen.has(flag)) {
      return false;
    }
    seen.add(flag);
  }
  return !(seen.has("--dry-run") && !seen.has("--fix"));
}

function validArguments(args: string[]): boolean {
  const [command] = args;
  if (!command) {
    return false;
  }
  if (command === "doctor") {
    return validDoctorArguments(args);
  }
  const counts: Record<string, number[]> = {
    pair: [2],
    enroll: [2],
    "deep-link": [2],
    "update-apply": [2],
    run: [1],
    "--version": [1],
    status: [1],
    open: [1],
    update: [1],
    revoke: [1],
    extend: [1, 2],
    notifications: [1, 2],
  };
  const expected = Object.hasOwn(counts, command) ? counts[command] : undefined;
  if (expected) {
    return expected.includes(args.length);
  }
  return validGroupArguments(command, args[1], args.length);
}

function validGroupArguments(
  command: string,
  subcommand: string | undefined,
  length: number
): boolean {
  if (
    (command === "sessions" || command === "mcp" || command === "sharing") &&
    length === 1
  ) {
    return true;
  }
  const groups: Record<string, Record<string, number[]>> = {
    service: { install: [2] },
    sessions: { list: [2], kill: [3] },
    desktop: { status: [2], stop: [2], resume: [2] },
    mcp: { list: [2], on: [3], off: [3], forget: [3] },
    sharing: { show: [2], change: [2], stop: [2] },
    browser: {
      list: [2],
      profiles: [2],
      status: [2],
      open: [2],
      takeover: [2],
      return: [2],
      use: [3],
      remove: [3],
      import: [3, 4],
    },
  };
  return Boolean(subcommand && groups[command]?.[subcommand]?.includes(length));
}

function usage(failed = false): void {
  const text = [
    "Usage: hither COMMAND",
    "  pair CODE",
    "  enroll CODE",
    "  deep-link URL",
    "  update-apply PLAN",
    "  run",
    "  service install",
    "  status",
    "  open",
    "  update",
    "  doctor [--json] [--fix [--dry-run]]",
    "  revoke",
    "  extend [list|CONNECTION_ID]",
    "  notifications [on|off]",
    "  sessions [list|kill SESSION_ID]",
    "  desktop status|stop|resume",
    "  mcp [list|on SERVER_ID|off SERVER_ID|forget SERVER_ID]",
    "  sharing [show|change|stop]",
    "  browser status|open|takeover|return|use blank|use PROFILE_ID",
    "  browser list|profiles|import BROWSER [PROFILE_ID]|remove PROFILE_ID",
  ].join("\n");
  if (failed) {
    console.error(text);
    process.exitCode = 1;
    return;
  }
  console.log(text);
}
