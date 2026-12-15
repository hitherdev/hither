import { z } from "zod";

import { consentLabel } from "../../shared/consent-label";
import { ask, dialogAvailable, notify } from "../consent-dialog";
import { withInteraction } from "../local-interaction";
import { humanError } from "../prompt";
import {
  agentBrowserStatus,
  changeBrowserCopy,
  openAgentBrowser,
  returnAgentBrowser,
  stopImportedBrowser,
} from "./browser";
import {
  importBrowserSession,
  listImportedProfiles,
  readImportedProfile,
  removeImportedProfile,
  resolveSourceProfile,
  selectProfile,
  selectedProfile,
} from "./profiles";
import {
  browserSources,
  discoverMenuProfiles,
  sourceEnvironment,
} from "./sources";
import type { SourceEnvironment } from "./sources";

export interface BrowserMenuItem {
  icon?: string;
  id?: string;
  title: string;
  enabled?: boolean;
  items?: BrowserMenuItem[];
}

type Status = Awaited<ReturnType<typeof agentBrowserStatus>>;
type Copy = Awaited<ReturnType<typeof readImportedProfile>> | undefined;

const sourceCacheTtlMs = 15_000;
let cachedSources: { at: number; items: BrowserMenuItem[] } | undefined;

/** What agents use now, then who holds it: facts, not actions. */
function statusLines(status: Status, copy: Copy): BrowserMenuItem[] {
  let summary = "Fresh browser (no saved sign-ins)";
  if (status.missing) {
    summary = "Saved browser copy unavailable. Pick another below";
  } else if (copy) {
    summary = `Using sign-ins from ${copy.name}`;
  }
  const lines: BrowserMenuItem[] = [
    { title: summary, icon: copy?.source, enabled: false },
  ];
  if (status.heldByPerson) {
    lines.push({ title: "Paused (you’re in control)", enabled: false });
  } else if (status.controller) {
    lines.push({
      title: `In use by ${status.controller}`,
      enabled: false,
    });
  }
  if (copy) {
    lines.push({
      title: `Updated ${copyAge(copy.importedAt)}`,
      enabled: false,
    });
  }
  return lines;
}

/** Open, Take over or Return control, and which profile agents use. */
function controlItems(status: Status): BrowserMenuItem[] {
  const items: BrowserMenuItem[] = [];
  const canOpen = status.visible && !status.missing;
  if (canOpen) {
    items.push({ id: "browser:open", title: "Open AI browser" });
  }
  if (status.otherProfileHeld) {
    items.push({ id: "browser:return", title: "Release other profile" });
  } else if (status.heldByPerson) {
    items.push({ id: "browser:return", title: "Hand back to AI" });
  } else if (canOpen) {
    items.push(
      status.controller
        ? { id: "browser:takeover", title: "Take over browser" }
        : { id: "browser:signin", title: "Sign in yourself" }
    );
  }
  return items;
}

async function profileItems(
  status: Status,
  copy: Copy
): Promise<BrowserMenuItem[]> {
  const items: BrowserMenuItem[] = [];
  if (copy || status.missing) {
    items.push({
      id: "browser:use:blank",
      title: "Start fresh (no saved sign-ins)",
    });
  }
  for (const other of await listImportedProfiles()) {
    if (other.id !== copy?.id) {
      items.push({
        id: `browser:use:${other.id}`,
        title: `Use sign-ins from ${other.name}`,
        icon: other.source,
      });
    }
  }
  return items;
}

/** Copying asks in a dialog, so it is offered only where one can show. */
async function copyItems(
  context: SourceEnvironment,
  copy: Copy,
  useCache: boolean
): Promise<BrowserMenuItem[]> {
  const now = Date.now();
  let sources: BrowserMenuItem[];
  if (useCache && cachedSources && now - cachedSources.at < sourceCacheTtlMs) {
    sources = cachedSources.items;
  } else {
    sources = [];
    for (const source of browserSources) {
      for (const profile of await discoverMenuProfiles(source, context)) {
        sources.push({
          id: `browser:copy:${source.id}:${encodeURIComponent(profile.directory)}`,
          title: `${source.name} · ${profile.name}`,
          icon: source.id,
        });
      }
    }
    if (useCache) {
      cachedSources = { at: now, items: sources };
    }
  }
  const items: BrowserMenuItem[] = [
    {
      title: "Copy from",
      items: sources,
      enabled: sources.length > 0,
    },
  ];
  if (copy) {
    items.push(
      { id: "browser:refresh", title: "Refresh sign-ins" },
      { id: "browser:remove", title: "Remove copied sign-ins…" }
    );
  }
  return items;
}

export async function browserMenu(
  context?: SourceEnvironment,
  dialogs = dialogAvailable()
): Promise<BrowserMenuItem> {
  const useCache = context === undefined;
  const resolved = context ?? sourceEnvironment();
  const status = await agentBrowserStatus();
  const copy = status.selected
    ? await readImportedProfile(status.selected.id)
    : undefined;
  return {
    title: "Browser",
    items: [
      ...statusLines(status, copy),
      ...controlItems(status),
      ...(await profileItems(status, copy)),
      ...(dialogs ? await copyItems(resolved, copy, useCache) : []),
    ],
  };
}

function invalidatesSourceCache(id: string): boolean {
  return (
    id.startsWith("browser:copy:") ||
    id === "browser:refresh" ||
    id === "browser:remove"
  );
}

export async function browserClicked(
  id: string,
  onFailure?: (error: unknown) => void
): Promise<boolean> {
  if (!id.startsWith("browser:")) {
    return false;
  }
  if (invalidatesSourceCache(id)) {
    cachedSources = undefined;
  }
  // Opening, Take over, Return control and choosing a profile ask nothing.
  if (
    id === "browser:open" ||
    id === "browser:takeover" ||
    id === "browser:signin"
  ) {
    await openAgentBrowser(id !== "browser:open");
    return true;
  }
  if (id === "browser:return") {
    returnAgentBrowser();
    return true;
  }
  if (id.startsWith("browser:use:")) {
    await chooseProfile(id.slice("browser:use:".length));
    return true;
  }
  if (!dialogAvailable()) {
    return true;
  }
  await withInteraction(async () => {
    try {
      await changeBrowserCopy(async () => await changeCopy(id));
    } catch (error) {
      onFailure?.(error);
      await notify(humanError(error, false));
    }
  });
  return true;
}

/** Which profile agents use when they name none: "blank" or a copy's ID. */
export async function chooseProfile(profile: string): Promise<void> {
  if (profile !== "blank" && !z.uuid().safeParse(profile).success) {
    throw new Error("invalid_browser_profile");
  }
  await selectProfile(profile);
}

async function changeCopy(id: string): Promise<void> {
  const copy = await selectedProfile();
  if (id === "browser:remove") {
    await removeCopy(copy);
    return;
  }
  const { source, profile } = copySource(id, copy);
  if (!source || !profile) {
    throw new Error("source_profile_missing");
  }
  const selected = await resolveSourceProfile(source, { directory: profile });
  const sourceName = consentLabel(
    `${selected.source.name} · ${selected.profile.name}`
  );
  const replacement = copy
    ? ` This replaces the copy of ${consentLabel(copy.name)}.`
    : "";
  if (
    (await ask(
      `Copy cookies, history and bookmarks from ${sourceName} into the agent's browser? Passwords, tabs, extensions and local storage are never copied. Any agent with Browser permission on this computer can use the copied sign-ins.${replacement} The source browser can stay open.`
    )) !== true
  ) {
    return;
  }
  if (copy) {
    await stopImportedBrowser(copy.id);
  }
  await copyWithRetry(source, profile, copy?.id);
}

async function copyWithRetry(
  source: string,
  profile: string,
  replaceId?: string
): Promise<void> {
  for (;;) {
    try {
      const result = await importBrowserSession(source, undefined, {
        sourceDirectory: profile,
        select: true,
        replaceId,
        approve: async () => true,
      });
      const reasons = Object.entries(result.skippedReasons)
        .map(([reason, count]) => `${count} ${reason.replaceAll("_", " ")}`)
        .join(", ");
      await notify(
        `Copied ${result.imported} cookies; skipped ${result.skipped}${reasons ? `: ${reasons}` : ""}. ${result.history} history entries and ${result.bookmarks} bookmarks copied. No passwords copied.`
      );
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("source_browser_running")
      ) {
        throw error;
      }
      if (
        (await ask(
          "Quit the source browser before copying, then choose Retry.",
          "retry"
        )) !== true
      ) {
        return;
      }
    }
  }
}

function copyAge(date: string): string {
  const days = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(date)) / 86_400_000)
  );
  if (days === 0) {
    return "today";
  }
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

async function removeCopy(
  copy: Awaited<ReturnType<typeof selectedProfile>>
): Promise<void> {
  if (!copy) {
    return;
  }
  if (
    (await ask(
      "Remove the agent's browser copy and its sign-ins? This does not sign out your source browser."
    )) !== true
  ) {
    return;
  }
  await stopImportedBrowser(copy.id);
  await removeImportedProfile(copy.id, async () => true);
}

function copySource(
  id: string,
  copy: Awaited<ReturnType<typeof selectedProfile>>
) {
  if (id === "browser:refresh") {
    return { source: copy?.source, profile: copy?.sourceProfile };
  }
  const parts = id.split(":");
  return { source: parts[2], profile: decodeURIComponent(parts[3] ?? "") };
}
