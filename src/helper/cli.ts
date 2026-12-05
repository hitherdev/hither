import { isSea } from "node:sea";

import { helperProtocolVersion } from "../shared/protocol";
import { run } from "./connection";
import { openDeepLink } from "./deep-link";
import { doctorCommand } from "./doctor";
import { enroll, pair } from "./enrollment";
import { localCommand } from "./local-cli";
import { withInteraction } from "./local-interaction";
import { openMacApp, macBundleRoot } from "./mac-app";
import { applyMacUpdate } from "./mac-update-apply";
import { prepareHelperRuntime } from "./os-runtime";
import { serviceInstall } from "./service";

const commands = new Map<string, (value: string) => Promise<void>>([
  ["deep-link", openDeepLink],
  ["pair", async (code) => await withInteraction(async () => await pair(code))],
  [
    "enroll",
    async (code) => await withInteraction(async () => await enroll(code)),
  ],
  ["update-apply", applyMacUpdate],
  ["run", run],
  [
    "service",
    async (value) => {
      if (value === "prepare") {
        console.log(await prepareHelperRuntime());
        return;
      }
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
      console.log(`hither protocol ${helperProtocolVersion}`);
    },
  ],
  ["status", async () => await localCommand(["status"])],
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
  // Only the downloaded app opens setup; the installer's bundle runs a script.
  if (!command && isSea() && process.platform === "darwin" && macBundleRoot()) {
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
    ["extend", "sessions", "browser", "notifications"].includes(command)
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
  if (command === "sessions" && length === 1) {
    return true;
  }
  const groups: Record<string, Record<string, number[]>> = {
    service: { install: [2], prepare: [2] },
    sessions: { list: [2], kill: [3] },
    browser: { list: [2], profiles: [2], remove: [3], import: [3, 4] },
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
    "  service install|prepare",
    "  status",
    "  doctor [--json] [--fix [--dry-run]]",
    "  revoke",
    "  extend [list|CONNECTION_ID]",
    "  notifications [on|off]",
    "  sessions [list|kill SESSION_ID]",
    "  browser list|profiles|import BROWSER [PROFILE_ID]|remove PROFILE_ID",
  ].join("\n");
  if (failed) {
    console.error(text);
    process.exitCode = 1;
    return;
  }
  console.log(text);
}
