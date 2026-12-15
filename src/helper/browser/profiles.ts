import { randomUUID } from "node:crypto";
import {
  mkdir,
  rename,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import { z } from "zod";

import { confirm } from "../confirm";
import { stateDir } from "../state";
import { openCookieBrowser } from "./cdp";
import type { CookieRead } from "./cookie";
import {
  readCookieDatabase,
  readChromiumDatabase,
  readFirefoxDatabase,
} from "./cookie-database";
import { readBrowserData, saveBrowserData } from "./data";
import type { BrowserData } from "./data";
import { downloadBrowser, downloadedBrowser } from "./download";
import { resolveCookieKeys } from "./keys";
import { parseSafariCookies } from "./safari";
import {
  browserSources,
  discoverProfiles,
  fileExists,
  sourceEnvironment,
} from "./sources";
import type { SourceEnvironment, SourceProfile } from "./sources";

const profileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  source: z.string(),
  importedAt: z.string(),
  executable: z.string().refine(isAbsolute),
  sourceProfile: z.string().optional(),
});
export type ImportedProfile = z.infer<typeof profileSchema>;
const profilesRoot = join(stateDir, "browser-profiles");

export function profileDirectory(id: string): string {
  if (!z.uuid().safeParse(id).success) {
    throw new Error("invalid_browser_profile");
  }
  return join(profilesRoot, id);
}

export async function readImportedProfile(
  id: string
): Promise<ImportedProfile> {
  const profile = profileSchema.parse(
    JSON.parse(
      await readFile(join(profileDirectory(id), "profile.json"), "utf-8")
    )
  );
  if (profile.id !== id) {
    throw new Error("invalid_browser_profile");
  }
  return profile;
}

export async function listImportedProfiles() {
  let entries: string[];
  try {
    entries = await readdir(profilesRoot);
  } catch {
    return [];
  }
  const profiles: Omit<ImportedProfile, "executable">[] = [];
  for (const id of entries) {
    if (!z.uuid().safeParse(id).success) {
      continue;
    }
    try {
      const metadata = await readImportedProfile(id);
      profiles.push({
        id: metadata.id,
        name: metadata.name,
        source: metadata.source,
        importedAt: metadata.importedAt,
      });
    } catch {
      /* An interrupted import is never advertised as ready. */
    }
  }
  return profiles;
}

/** The browser Hither would launch, or null when it would need a download. */
export async function findExistingAutomationBrowser(
  context = sourceEnvironment()
): Promise<string | null> {
  const override = context.env.HITHER_BROWSER_EXECUTABLE;
  if (override) {
    return (await usableOverride(override)) ? override : null;
  }
  return (
    (await installedBrowser(context)) ??
    (await downloadedBrowser(context.platform))
  );
}

export async function findAutomationBrowser(
  context = sourceEnvironment()
): Promise<string> {
  const override = context.env.HITHER_BROWSER_EXECUTABLE;
  if (override) {
    if (basename(override).includes("headless-shell")) {
      throw new Error(
        "automation_browser_missing: use full Chrome or Chromium; headless-shell does not restore session cookies"
      );
    }
    if (!(await usableOverride(override))) {
      throw new Error("invalid_browser_executable");
    }
    return override;
  }
  return (
    (await installedBrowser(context)) ??
    (await downloadBrowser(context.platform))
  );
}

async function usableOverride(override: string): Promise<boolean> {
  return (
    !basename(override).includes("headless-shell") &&
    isAbsolute(override) &&
    (await fileExists(override))
  );
}

async function installedBrowser(
  context: SourceEnvironment
): Promise<string | null> {
  for (const candidate of automationCandidates(context)) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function automationCandidates(context: SourceEnvironment): string[] {
  const candidates: string[] = [];
  if (context.platform === "darwin") {
    for (const [app, binary] of [
      ["Google Chrome", "Google Chrome"],
      ["Chromium", "Chromium"],
      ["Helium", "Helium"],
      ["Microsoft Edge", "Microsoft Edge"],
      ["Brave Browser", "Brave Browser"],
    ]) {
      candidates.push(
        `/Applications/${app}.app/Contents/MacOS/${binary}`,
        join(context.home, `Applications/${app}.app/Contents/MacOS/${binary}`)
      );
    }
  } else if (context.platform === "win32") {
    for (const base of [
      context.env.PROGRAMFILES,
      context.env["PROGRAMFILES(X86)"],
      context.env.LOCALAPPDATA,
    ]) {
      if (base) {
        candidates.push(
          join(base, "Google/Chrome/Application/chrome.exe"),
          join(base, "Microsoft/Edge/Application/msedge.exe"),
          join(base, "BraveSoftware/Brave-Browser/Application/brave.exe")
        );
      }
    }
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
      "/usr/bin/brave-browser"
    );
  }
  return candidates;
}

async function checkImportedBrowserClosed(
  profile: Pick<SourceProfile, "root">
): Promise<void> {
  let lock: string;
  try {
    lock = await readlink(join(profile.root, "SingletonLock"));
  } catch {
    return;
  }
  const match = /^(.*)-(\d+)$/.exec(lock);
  if (!match || match[1] !== hostname()) {
    throw new Error(
      "browser_copy_in_use: Hither's browser is in use; close it before changing its copy"
    );
  }
  try {
    process.kill(Number(match[2]), 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return;
    }
    throw new Error(
      "browser_copy_in_use: cannot verify that Hither's browser is closed",
      { cause: error }
    );
  }
  throw new Error(
    "browser_copy_in_use: Hither's browser is in use; close it before changing its copy"
  );
}

async function readSourceCookies(
  sourceId: string,
  profile: SourceProfile,
  os: NodeJS.Platform
): Promise<CookieRead> {
  const source = browserSources.find((item) => item.id === sourceId)!;
  if (source.engine === "safari") {
    try {
      return {
        cookies: parseSafariCookies(await readFile(profile.database)),
        skipped: 0,
        skippedReasons: {},
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") {
        throw new Error(
          "safari_needs_full_disk_access: grant Full Disk Access to the Hither app, then retry",
          { cause: error }
        );
      }
      throw error;
    }
  }
  if (source.engine === "firefox") {
    return await readCookieDatabase(profile.database, readFirefoxDatabase);
  }
  const keys = await resolveCookieKeys(source, profile.root, os);
  return await readCookieDatabase(profile.database, (db) =>
    readChromiumDatabase(db, keys, os)
  );
}

export interface ImportOptions {
  context?: SourceEnvironment;
  approve?: typeof confirm;
  openBrowser?: typeof openCookieBrowser;
  /** Make this copy the one agents use when a call names no profile. */
  select?: boolean;
  replaceId?: string;
  sourceDirectory?: string;
}

function emptyImportError(skippedReasons: Record<string, number>): Error {
  return Object.assign(
    new Error(
      `browser_import_empty: no importable cookies; ${JSON.stringify(skippedReasons)}`
    ),
    { skippedReasons }
  );
}

export async function importBrowserSession(
  sourceId: string,
  profileId?: string,
  options: ImportOptions = {}
) {
  const context = options.context ?? sourceEnvironment();
  const { source, profile } = await resolveSourceProfile(
    sourceId,
    { id: profileId, directory: options.sourceDirectory },
    context
  );
  const executable = await findAutomationBrowser(context);
  const approved = await (options.approve ?? confirm)(
    `Copy cookies, history and bookmarks from ${source.name} / ${profile.name} into a separate agent browser profile?\n\nThe agent can act in every tab of the separate browser with these imported sign-ins.\nPasswords, local storage and tabs are not copied.\nSafari history and bookmarks come from its default store.\nThis is a one-time copy. The source browser can stay open.\nmacOS may ask for Keychain access; choose Allow once, not Always Allow.`
  );
  if (!approved) {
    throw new Error("browser_import_denied");
  }
  if (options.replaceId) {
    await checkImportedBrowserClosed({
      root: join(profileDirectory(options.replaceId), "data"),
    });
  }
  const read = await readSourceCookies(sourceId, profile, context.platform);
  if (read.cookies.length === 0) {
    throw emptyImportError(read.skippedReasons);
  }
  return await saveImportedSession(
    {
      name: `${source.name} · ${profile.name}`,
      source: source.id,
      executable,
      sourceProfile: profile.directory,
    },
    read,
    options.openBrowser ?? openCookieBrowser,
    await readBrowserData(source, profile, context.home),
    options.replaceId,
    options.select === true
  );
}

export async function resolveSourceProfile(
  sourceId: string,
  selection: { id?: string; directory?: string },
  context: SourceEnvironment = sourceEnvironment()
) {
  const source = browserSources.find((item) => item.id === sourceId);
  if (!source) {
    throw new Error("unknown_browser: run hither browser list");
  }
  const profiles = await discoverProfiles(source, context);
  const profile =
    selection.directory === undefined
      ? selectNumberedProfile(profiles, selection.id)
      : profiles.find((item) => item.directory === selection.directory);
  if (selection.directory !== undefined && !profile) {
    throw new Error("source_profile_missing");
  }
  if (!profile) {
    throw new Error(
      "source_profile_required: run hither browser list and select a profile ID"
    );
  }
  return { source, profile };
}

function cookieSkipReason(
  cookie: CookieRead["cookies"][number]
): string | undefined {
  if (cookie.sameSite === "None" && !cookie.secure) {
    return "cookie_rejected";
  }
  if (cookie.expires !== undefined && cookie.expires <= Date.now() / 1000) {
    return "expired";
  }
  return undefined;
}

async function importCookies(
  browser: Awaited<ReturnType<typeof openCookieBrowser>>,
  read: CookieRead
) {
  let imported = 0;
  let { skipped } = read;
  const skippedReasons = { ...read.skippedReasons };
  for (const cookie of read.cookies) {
    const skip = cookieSkipReason(cookie);
    if (skip) {
      skipped++;
      skippedReasons[skip] = (skippedReasons[skip] ?? 0) + 1;
      continue;
    }
    try {
      await browser.request("Storage.setCookies", { cookies: [cookie] });
      imported++;
    } catch (error) {
      if ((error as Error).message !== "browser_cookie_rejected") {
        throw error;
      }
      skipped++;
      const reason = cookie.partitionKey
        ? "partition_rejected"
        : "cookie_rejected";
      skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
    }
  }
  return { imported, skipped, skippedReasons };
}

async function saveImportedSession(
  metadata: Omit<ImportedProfile, "id" | "importedAt">,
  read: CookieRead,
  open: typeof openCookieBrowser,
  data: BrowserData,
  replaceId?: string,
  select = false
) {
  const id = replaceId ?? randomUUID();
  const directory = join(profilesRoot, `.${id}-${randomUUID()}`);
  await mkdir(profilesRoot, { recursive: true, mode: 0o700 });
  await mkdir(directory, { mode: 0o700 });
  let imported = 0;
  let { skipped } = read;
  const skippedReasons = { ...read.skippedReasons };
  try {
    const browser = await open(metadata.executable, join(directory, "data"));
    try {
      const result = await importCookies(browser, read);
      ({ imported, skipped } = result);
      Object.assign(skippedReasons, result.skippedReasons);
    } finally {
      await browser.close();
    }
    if (imported === 0) {
      throw emptyImportError(skippedReasons);
    }
    await saveBrowserData(join(directory, "data"), data, metadata.executable);
    const metadataFile: ImportedProfile = {
      ...metadata,
      id,
      importedAt: new Date().toISOString(),
    };
    await writeFile(
      join(directory, "profile.json"),
      JSON.stringify(metadataFile),
      { mode: 0o600 }
    );
    await installProfile(directory, id, replaceId !== undefined);
    if (select) {
      await selectProfile(id);
    }
    return {
      id,
      name: metadata.name,
      imported,
      skipped,
      skippedReasons,
      history: data.history.length,
      bookmarks: data.bookmarks.length,
    };
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "browser_import_cleanup_failed",
        { cause: cleanupError }
      );
    }
    throw error;
  }
}

export async function removeImportedProfile(
  id: string,
  approve = confirm
): Promise<void> {
  await readImportedProfile(id);
  await checkImportedBrowserClosed({
    root: join(profileDirectory(id), "data"),
  });
  if (
    !(await approve(
      "Delete this agent browser profile and its copied sessions? This does not sign out the source browser."
    ))
  ) {
    throw new Error("browser_removal_denied");
  }
  await rm(profileDirectory(id), { recursive: true });
  // The person removed the copy agents used: they get the blank browser,
  // as the person chose, never another copy.
  if ((await readSelection()) === id) {
    await selectProfile("blank");
  }
}

const selectionPath = () => join(profilesRoot, "selected");

async function readSelection(): Promise<string | undefined> {
  try {
    return (await readFile(selectionPath(), "utf-8")).trim() || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/**
 * The copy agents use when a call names no profile, or undefined for the
 * blank browser. A chosen copy that can't be read fails the call: Hither
 * never falls back to another profile with different sign-ins.
 */
export async function selectedProfile(): Promise<ImportedProfile | undefined> {
  const id = await readSelection();
  if (id === undefined || id === "blank") {
    return undefined;
  }
  try {
    return await readImportedProfile(id);
  } catch (error) {
    throw new Error(
      "browser_profile_missing: The browser copy the person chose for agents on this machine can't be read. Nothing was sent. Ask them to choose Use the default browser profile instead or copy sign-ins again in Hither.",
      { cause: error }
    );
  }
}

/** The person's choice, at the machine, of what agents use by default. */
export async function selectProfile(id: string): Promise<void> {
  if (id !== "blank") {
    await readImportedProfile(id);
  }
  await mkdir(profilesRoot, { recursive: true, mode: 0o700 });
  const temporary = `${selectionPath()}.${process.pid}.tmp`;
  await writeFile(temporary, id, { mode: 0o600 });
  await rename(temporary, selectionPath());
}

async function installProfile(
  directory: string,
  id: string,
  replace: boolean
): Promise<void> {
  const destination = profileDirectory(id);
  if (!replace) {
    await rename(directory, destination);
    return;
  }
  const previous = join(profilesRoot, `.${id}-previous-${randomUUID()}`);
  await rename(destination, previous);
  try {
    await rename(directory, destination);
  } catch (error) {
    try {
      await rename(previous, destination);
    } catch (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        "browser_profile_restore_failed",
        { cause: restoreError }
      );
    }
    throw error;
  }
  await rm(previous, { recursive: true });
}

function selectNumberedProfile(
  profiles: SourceProfile[],
  id?: string
): SourceProfile | undefined {
  if (id !== undefined) {
    return profiles.find((item) => item.id === id);
  }
  if (profiles.length === 1) {
    return profiles[0];
  }
  return undefined;
}
