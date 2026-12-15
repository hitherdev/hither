import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { stateDir } from "../state";
import { browserHeadless } from "./headless";
// Keep the computer's locale and timezone. Only remove automation launch signals.
export async function managedBrowserFlags(
  executable: string
): Promise<string[]> {
  const flags = [
    "--restore-last-session",
    "--disable-blink-features=AutomationControlled",
    "--window-size=1365,900",
  ];
  if (!browserHeadless()) {
    // A named window, set apart from the person's own browser windows.
    flags.push("--window-name=Hither agent browser");
    if (process.platform === "linux") {
      flags.push("--class=HitherAgentBrowser");
    }
  }
  if (process.env.HITHER_BROWSER_HEADLESS === "1") {
    // Read this binary's platform UA; remove only the headless product marker.
    flags.push(`--user-agent=${await cachedUserAgent(executable)}`);
  }
  return flags;
}

async function nativeUserAgent(executable: string): Promise<string> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { openCookieBrowser } = await import("./cdp");
  const directory = await mkdtemp(join(tmpdir(), "hither-ua-"));
  try {
    const browser = await openCookieBrowser(executable, directory);
    try {
      const result = (await browser.request("Browser.getVersion")) as {
        userAgent: string;
      };
      return result.userAgent.replaceAll("HeadlessChrome/", "Chrome/");
    } finally {
      await browser.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function cachedUserAgent(executable: string): Promise<string> {
  const modified = (await stat(executable)).mtimeMs;
  const path = join(stateDir, "browser-user-agents.json");
  const entries: {
    executable: string;
    modified: number;
    ua: string;
    saved: number;
  }[] = [];
  try {
    const stored: unknown = JSON.parse(await readFile(path, "utf-8"));
    if (Array.isArray(stored)) {
      for (const entry of stored.slice(-8) as (typeof entries)[number][]) {
        if (
          typeof entry?.ua === "string" &&
          entry.saved > Date.now() - 7 * 86_400_000
        ) {
          entries.push(entry);
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const found = entries.find(
    (entry) => entry.executable === executable && entry.modified === modified
  );
  if (found) {
    return found.ua;
  }
  const ua = await nativeUserAgent(executable);
  entries.push({ executable, modified, ua, saved: Date.now() });
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(entries.slice(-8)), { mode: 0o600 });
  return ua;
}
