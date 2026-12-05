import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { browserPackage } from "../../shared/browser-backend";
import {
  isSnapshotToolName,
  truncateSnapshotResult,
} from "../../shared/snapshot-truncation";
import { BundledMcp } from "../plugins/bundled-mcp";
import { ensureBundledTool, runtimeNode } from "../plugins/command";
import type { BundledToolSpec } from "../plugins/command";
import { stateDir } from "../state";
import { browserHeadless } from "./headless";
import { managedBrowserFlags } from "./launch";
import {
  defaultBrowserProfile,
  listImportedProfiles,
  profileDirectory,
  readImportedProfile,
  findAutomationBrowser,
} from "./profiles";

export const chromeDevtoolsTool: BundledToolSpec = {
  packageName: browserPackage.name,
  version: browserPackage.version,
  errorPrefix: "browser",
  resolveCommand: (packageDir, args) => ({
    executable: runtimeNode(),
    args: [join(packageDir, "build/src/bin/chrome-devtools-mcp.js"), ...args],
  }),
};

type BrowserLaunch = "chrome" | { directory: string; executable: string };
export class BrowserMcp extends BundledMcp {
  readonly name: BrowserLaunch;
  constructor(name: BrowserLaunch, launch: typeof spawn = spawn) {
    super(async () => await browserCommand(name), "browser", launch);
    this.name = name;
  }
}

async function browserCommand(name: BrowserLaunch) {
  const args = ["--no-usage-statistics", "--no-performance-crux"];
  const profile =
    typeof name === "string"
      ? {
          directory: join(stateDir, "browser-managed", "default"),
          executable: await findAutomationBrowser(),
        }
      : name;
  await mkdir(profile.directory, { recursive: true, mode: 0o700 });
  args.push(
    "--user-data-dir",
    profile.directory,
    "--executablePath",
    profile.executable,
    "--ignoreDefaultChromeArg=--enable-automation"
  );
  for (const flag of await managedBrowserFlags(profile.executable)) {
    args.push(`--chromeArg=${flag}`);
  }
  if (browserHeadless()) {
    args.push("--headless");
  }
  return await ensureBundledTool(chromeDevtoolsTool, args);
}

let managedBrowser: BrowserMcp | undefined;
const importedBrowsers = new Map<string, BrowserMcp>();

let copyChanging = false;
let activeCalls = 0;

export async function changeBrowserCopy(
  change: () => Promise<void>
): Promise<void> {
  if (copyChanging || activeCalls > 0) {
    throw new Error(
      "browser_busy: wait for the current browser call, then retry"
    );
  }
  copyChanging = true;
  try {
    await change();
  } finally {
    copyChanging = false;
  }
}

export async function callBrowser(
  args: Record<string, unknown>
): Promise<unknown> {
  if (copyChanging) {
    throw new Error("browser_copy_in_progress");
  }
  activeCalls++;
  try {
    return await invokeBrowser(args);
  } finally {
    activeCalls--;
  }
}

async function invokeBrowser(args: Record<string, unknown>): Promise<unknown> {
  if (args.name === "profiles/list") {
    return { profiles: await listImportedProfiles() };
  }
  if (args.profile === undefined) {
    const profile = await defaultBrowserProfile();
    if (profile) {
      return await invokeBrowser({ ...args, profile: profile.id });
    }
    const name = String(args.name);
    const result = await browserFor().call(name, args.arguments);
    return isSnapshotToolName(name)
      ? truncateSnapshotResult(result, { kind: "browser" })
      : result;
  }
  if (typeof args.profile !== "string") {
    throw new TypeError("invalid_browser_profile");
  }
  const metadata = await readImportedProfile(args.profile);
  let browser = importedBrowsers.get(metadata.id);
  if (!browser) {
    browser = new BrowserMcp({
      directory: join(profileDirectory(metadata.id), "data"),
      executable: metadata.executable,
    });
    importedBrowsers.set(metadata.id, browser);
  }
  const name = String(args.name);
  const result = await browser.call(name, args.arguments);
  return isSnapshotToolName(name)
    ? truncateSnapshotResult(result, { kind: "browser" })
    : result;
}

export function browserFor(): BrowserMcp {
  managedBrowser ??= new BrowserMcp("chrome");
  return managedBrowser;
}

export async function stopImportedBrowser(id: string): Promise<void> {
  await importedBrowsers.get(id)?.stop();
  importedBrowsers.delete(id);
}
