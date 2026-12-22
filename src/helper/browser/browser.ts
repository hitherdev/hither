import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { AccessPolicy } from "../../shared/protocol";
import {
  isSnapshotToolName,
  truncateSnapshotResult,
} from "../../shared/snapshot-truncation";
import { BundledMcp } from "../plugins/bundled-mcp";
import { scriptCommand, toolDirectory } from "../release";
import { stateDir } from "../state";
import {
  acquireBrowser,
  browserControl,
  browserExited,
  browserHeld,
  releaseBrowser,
  returnBrowser,
  takeOverBrowser,
} from "./control";
import { browserHeadless } from "./headless";
import { managedBrowserFlags } from "./launch";
import {
  listImportedProfiles,
  profileDirectory,
  readImportedProfile,
  findAutomationBrowser,
  selectedProfile,
} from "./profiles";

/** The release's pinned chrome-devtools-mcp; Hither updates it with the helper. */
function chromeDevtoolsCommand(args: string[]) {
  const script = join(
    toolDirectory("chrome-devtools-mcp"),
    "out/Default/gen/src/bin/chrome-devtools-mcp.js"
  );
  if (!existsSync(script)) {
    throw new Error(
      "browser_tool_missing: This Hither installation is incomplete. Install Hither again from the setup page."
    );
  }
  const command = scriptCommand(script, args);
  // The package must never check npm for updates or send usage data.
  return {
    ...command,
    env: { ...command.env, CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" },
  };
}

type BrowserLaunch = "chrome" | { directory: string; executable: string };
export class BrowserMcp extends BundledMcp {
  readonly name: BrowserLaunch;
  constructor(
    name: BrowserLaunch,
    launch: typeof spawn = spawn,
    exited: () => void = () => {}
  ) {
    super(
      async () => ({
        ...(await browserCommand(name)),
        stopped: async () => exited(),
      }),
      "browser",
      launch
    );
    this.name = name;
  }
}

async function browserCommand(name: BrowserLaunch) {
  // One agent holds a profile at a time (see control.ts), so tools act on
  // the selected page; per-page routing would require a pageId on every call.
  const args = [
    "--no-usage-statistics",
    "--no-performance-crux",
    "--no-page-id-routing",
  ];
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
  return chromeDevtoolsCommand(args);
}

/** One running browser per profile: "blank", or a copy's ID. */
const browsers = new Map<string, BrowserMcp>();

function browserAt(key: string, launch: () => BrowserLaunch): BrowserMcp {
  let browser = browsers.get(key);
  if (!browser) {
    browser = new BrowserMcp(launch(), spawn, () => browserExited(key));
    browsers.set(key, browser);
  }
  return browser;
}

/**
 * The profile a call names, else the one the person chose for agents. A
 * named or chosen copy that can't be read fails: never another profile.
 */
async function target(profile: unknown) {
  if (profile !== undefined && typeof profile !== "string") {
    throw new TypeError("invalid_browser_profile");
  }
  const metadata =
    profile === undefined
      ? await selectedProfile()
      : await readImportedProfile(profile);
  if (!metadata) {
    return { key: "blank", browser: browserAt("blank", () => "chrome") };
  }
  return {
    key: metadata.id,
    browser: browserAt(metadata.id, () => ({
      directory: join(profileDirectory(metadata.id), "data"),
      executable: metadata.executable,
    })),
  };
}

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

async function counted<T>(run: () => Promise<T>): Promise<T> {
  if (copyChanging) {
    throw new Error("browser_copy_in_progress");
  }
  activeCalls++;
  try {
    return await run();
  } finally {
    activeCalls--;
  }
}

export async function callBrowser(
  args: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<unknown> {
  return await counted(async () => await invokeBrowser(args, policy));
}

// Listing and describing tools read no page, so they take no control.
const discovery = new Set(["tools/list", "tools/describe"]);

async function invokeBrowser(
  args: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<unknown> {
  const name = String(args.name);
  if (name === "profiles/list") {
    return { profiles: await listImportedProfiles() };
  }
  if (name === "browser/release") {
    return { released: policy ? releaseBrowser(policy.authority) : false };
  }
  const { key, browser } = await target(args.profile);
  const control =
    policy && !discovery.has(name)
      ? acquireBrowser(
          key,
          policy.authority,
          policy.checkedAt,
          name,
          args.arguments
        )
      : undefined;
  // Startup can take a while: Take over or revocation in that time stops
  // the call before it reaches the browser, not after.
  const result = await browser.call(name, args.arguments, control?.admit);
  control?.confirm();
  return isSnapshotToolName(name)
    ? truncateSnapshotResult(result, { kind: "browser" })
    : result;
}

/** What the window and CLI show about the agent browser, read locally. */
export async function agentBrowserStatus() {
  const copy = await selectedProfile().catch(() => null);
  const key = copy === null ? null : (copy?.id ?? "blank");
  const control = key
    ? browserControl(key)
    : { controller: null, heldByPerson: false };
  return {
    selected: copy ? { id: copy.id, name: copy.name } : null,
    /** The chosen copy is missing: agents get an error until the person chooses again. */
    missing: copy === null,
    controller: control.controller,
    heldByPerson: control.heldByPerson,
    otherProfileHeld: browserHeld() !== null && !control.heldByPerson,
    running: key !== null && browsers.has(key),
    visible: !browserHeadless(),
  };
}

/**
 * The person's Open agent browser, and Take over. Opening starts the chosen
 * profile if needed and brings its current page forward, without changing
 * which page an agent works in. Take over first stops agents on it.
 */
export async function openAgentBrowser(takeOver: boolean): Promise<void> {
  if (browserHeadless()) {
    throw new Error(
      "browser_not_visible: The agent browser runs without a window on this machine because Hither has no graphical session. Start Hither from the desktop session to see it."
    );
  }
  await counted(async () => {
    const { key, browser } = await target(undefined);
    if (takeOver) {
      takeOverBrowser(key);
    }
    const page = selectedPage(await browser.call("list_pages", {}));
    if (page) {
      await browser.call("select_page", { pageId: page, bringToFront: true });
    }
  });
}

/** The page list's selected page, else its first; the agent's page stays selected. */
function selectedPage(result: unknown): number | undefined {
  const text = z
    .object({ content: z.array(z.object({ text: z.string().optional() })) })
    .catch({ content: [] })
    .parse(result)
    .content.map((part) => part.text ?? "")
    .join("\n");
  const match = /^(\d+): .*\[selected\]/m.exec(text) ?? /^(\d+): /m.exec(text);
  return match ? Number(match[1]) : undefined;
}

/** The person's Return control: agents may use the browser again, with fresh snapshots. */
export function returnAgentBrowser(): void {
  returnBrowser();
}

export async function stopImportedBrowser(id: string): Promise<void> {
  await browsers.get(id)?.stop();
  browsers.delete(id);
}
