import { ask, dialogAvailable, notify } from "../consent-dialog";
import { withInteraction } from "../local-interaction";
import { humanError } from "../prompt";
import { changeBrowserCopy, stopImportedBrowser } from "./browser";
import {
  defaultBrowserProfile,
  importBrowserSession,
  removeImportedProfile,
  resolveSourceProfile,
} from "./profiles";
import {
  browserSources,
  discoverMenuProfiles,
  sourceEnvironment,
} from "./sources";
import type { SourceEnvironment } from "./sources";

export interface BrowserMenuItem {
  id?: string;
  title: string;
  enabled?: boolean;
  items?: BrowserMenuItem[];
}

export async function browserMenu(
  context: SourceEnvironment = sourceEnvironment(),
  dialogs = dialogAvailable()
): Promise<BrowserMenuItem> {
  const copy = await defaultBrowserProfile();
  const items: BrowserMenuItem[] = [
    {
      title: copy
        ? `Agents use: copy of ${copy.name}, copied ${copyAge(copy.importedAt)}`
        : "Agents use: a blank browser",
      enabled: false,
    },
  ];
  if (!dialogs) {
    return { title: "Browser", items };
  }
  const sources: BrowserMenuItem[] = [];
  for (const source of browserSources) {
    for (const profile of await discoverMenuProfiles(source, context)) {
      sources.push({
        id: `browser:copy:${source.id}:${encodeURIComponent(profile.directory)}`,
        title: `${source.name} · ${profile.name}`,
      });
    }
  }
  items.push({
    title: "Copy sign-ins from",
    items: sources,
    enabled: sources.length > 0,
  });
  if (copy) {
    items.push(
      { id: "browser:refresh", title: "Refresh copy" },
      { id: "browser:remove", title: "Remove copy" }
    );
  }
  return { title: "Browser", items };
}

export async function browserClicked(
  id: string,
  onFailure?: (error: unknown) => void
): Promise<boolean> {
  if (!id.startsWith("browser:")) {
    return false;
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

async function changeCopy(id: string): Promise<void> {
  const copy = await defaultBrowserProfile();
  if (id === "browser:remove") {
    await removeCopy(copy);
    return;
  }
  const { source, profile } = copySource(id, copy);
  if (!source || !profile) {
    throw new Error("source_profile_missing");
  }
  const selected = await resolveSourceProfile(source, { directory: profile });
  const sourceName = `${selected.source.name} · ${selected.profile.name}`;
  const replacement = copy ? ` This replaces the copy of ${copy.name}.` : "";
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
        defaultCopy: true,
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
  copy: Awaited<ReturnType<typeof defaultBrowserProfile>>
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
  copy: Awaited<ReturnType<typeof defaultBrowserProfile>>
) {
  if (id === "browser:refresh") {
    return { source: copy?.source, profile: copy?.sourceProfile };
  }
  const parts = id.split(":");
  return { source: parts[2], profile: decodeURIComponent(parts[3] ?? "") };
}
