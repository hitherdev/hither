import { readFile, readdir, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface BrowserSource {
  id: string;
  name: string;
  engine: "chromium" | "firefox" | "safari";
  mac: string;
  linux?: string;
  windows?: string;
  service?: string;
  account?: string;
  secretApplication?: string;
}

// Paths and key names adapted from T3 Code's BrowserImport/Sources.ts.
export const browserSources: readonly BrowserSource[] = [
  {
    id: "chrome",
    name: "Chrome",
    engine: "chromium",
    mac: "Google/Chrome",
    linux: "google-chrome",
    windows: "Google/Chrome/User Data",
    service: "Chrome Safe Storage",
    account: "Chrome",
    secretApplication: "chrome",
  },
  {
    id: "chromium",
    name: "Chromium",
    engine: "chromium",
    mac: "Chromium",
    linux: "chromium",
    windows: "Chromium/User Data",
    service: "Chromium Safe Storage",
    account: "Chromium",
    secretApplication: "chromium",
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    engine: "chromium",
    mac: "Microsoft Edge",
    linux: "microsoft-edge",
    windows: "Microsoft/Edge/User Data",
    service: "Microsoft Edge Safe Storage",
    account: "Microsoft Edge",
    secretApplication: "msedge",
  },
  {
    id: "brave",
    name: "Brave",
    engine: "chromium",
    mac: "BraveSoftware/Brave-Browser",
    linux: "BraveSoftware/Brave-Browser",
    windows: "BraveSoftware/Brave-Browser/User Data",
    service: "Brave Safe Storage",
    account: "Brave",
    secretApplication: "brave",
  },
  {
    id: "vivaldi",
    name: "Vivaldi",
    engine: "chromium",
    mac: "Vivaldi",
    linux: "vivaldi",
    windows: "Vivaldi/User Data",
    service: "Vivaldi Safe Storage",
    account: "Vivaldi",
    secretApplication: "vivaldi",
  },
  {
    id: "opera",
    name: "Opera",
    engine: "chromium",
    mac: "com.operasoftware.Opera",
    linux: "opera",
    service: "Opera Safe Storage",
    account: "Opera",
    secretApplication: "opera",
  },
  {
    id: "arc",
    name: "Arc",
    engine: "chromium",
    mac: "Arc/User Data",
    windows:
      "Packages/TheBrowserCompany.Arc_ttt1ap7aakyb4/LocalCache/Local/Arc/User Data",
    service: "Arc Safe Storage",
    account: "Arc",
  },
  {
    id: "dia",
    name: "Dia",
    engine: "chromium",
    mac: "Dia/User Data",
    service: "Dia Safe Storage",
    account: "Dia",
  },
  {
    id: "helium",
    name: "Helium",
    engine: "chromium",
    mac: "net.imput.helium",
    linux: "net.imput.helium",
    windows: "imput/Helium/User Data",
    service: "Helium Storage Key",
    account: "Helium",
    secretApplication: "chromium",
  },
  {
    id: "firefox",
    name: "Firefox",
    engine: "firefox",
    mac: "Firefox",
    linux: ".mozilla/firefox",
    windows: "Mozilla/Firefox",
  },
  {
    id: "zen",
    name: "Zen",
    engine: "firefox",
    mac: "zen",
    linux: ".zen",
    windows: "zen",
  },
  {
    id: "librewolf",
    name: "LibreWolf",
    engine: "firefox",
    mac: "librewolf",
    linux: ".librewolf",
    windows: "librewolf",
  },
  {
    id: "safari",
    name: "Safari",
    engine: "safari",
    mac: "../Containers/com.apple.Safari/Data/Library/Cookies",
  },
];

export interface SourceEnvironment {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

export const sourceEnvironment = (): SourceEnvironment => ({
  home: homedir(),
  platform: platform(),
  env: process.env,
});

function linuxRoots(
  source: BrowserSource,
  context: SourceEnvironment
): string[] {
  if (!source.linux) {
    return [];
  }
  if (source.engine !== "firefox") {
    return [
      join(
        context.env.XDG_CONFIG_HOME ?? join(context.home, ".config"),
        source.linux
      ),
    ];
  }
  const roots = [join(context.home, source.linux)];
  if (source.id === "firefox") {
    roots.push(join(context.home, "snap/firefox/common/.mozilla/firefox"));
  }
  const flatpak =
    source.id === "firefox"
      ? "org.mozilla.firefox"
      : source.id === "zen"
        ? "app.zen_browser.zen"
        : "io.gitlab.librewolf-community";
  roots.push(join(context.home, ".var/app", flatpak, source.linux));
  return roots;
}

export function sourceRoots(
  source: BrowserSource,
  context: SourceEnvironment
): string[] {
  if (context.platform === "darwin") {
    return [join(context.home, "Library/Application Support", source.mac)];
  }
  if (context.platform === "linux") {
    return linuxRoots(source, context);
  }
  if (context.platform !== "win32") {
    return [];
  }
  const base =
    source.engine === "firefox"
      ? context.env.APPDATA
      : context.env.LOCALAPPDATA;
  return source.windows && base ? [join(base, source.windows)] : [];
}

export interface SourceProfile {
  id: string;
  name: string;
  root: string;
  directory: string;
  database: string;
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function safeSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !/[\\/\0]/.test(value)
  );
}

function firefoxProfile(section: string, root: string) {
  if (!/^\[Profile\d+\]/i.test(section.trim())) {
    return;
  }
  const fields = new Map(
    section.split(/\r?\n/).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    })
  );
  const path = fields.get("Path");
  if (!path || path.includes("\0")) {
    return;
  }
  if (fields.has("IsRelative") && !/^[01]$/.test(fields.get("IsRelative")!)) {
    return;
  }
  const directory = resolveFirefoxDirectory(
    root,
    path,
    fields.get("IsRelative") === "0"
  );
  if (directory === undefined) {
    return;
  }
  return { directory, name: fields.get("Name") || path };
}

function resolveFirefoxDirectory(
  root: string,
  path: string,
  absolute: boolean
): string | undefined {
  if (absolute !== isAbsolute(path)) {
    return undefined;
  }
  const directory = resolve(root, path);
  const inside = relative(root, directory);
  if (
    !absolute &&
    (inside === ".." || inside.startsWith("../") || inside.startsWith("..\\"))
  ) {
    return undefined;
  }
  return directory;
}

export function parseFirefoxProfiles(
  ini: string,
  root: string
): { directory: string; name: string }[] {
  const profiles: { directory: string; name: string }[] = [];
  for (const section of ini.split(/\r?\n(?=\[)/)) {
    const profile = firefoxProfile(section, root);
    if (profile) {
      profiles.push(profile);
    }
  }
  return profiles;
}

async function entries(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

async function firefoxProfiles(root: string) {
  let declared: { directory: string; name: string }[] = [];
  try {
    declared = parseFirefoxProfiles(
      await readFile(join(root, "profiles.ini"), "utf-8"),
      root
    );
  } catch {
    /* Scan profiles when metadata is absent. */
  }
  const scanned = await Promise.all(
    [root, join(root, "Profiles")].map(async (base) =>
      (await entries(base)).map((name) => ({
        directory: join(base, name),
        name,
      }))
    )
  );
  return [...declared, ...scanned.flat()];
}

async function chromiumProfiles(root: string) {
  const names = new Map<string, string>();
  try {
    const state = JSON.parse(
      await readFile(join(root, "Local State"), "utf-8")
    ) as { profile?: { info_cache?: Record<string, { name?: string }> } };
    for (const [directory, info] of Object.entries(
      state.profile?.info_cache ?? {}
    )) {
      if (safeSegment(directory)) {
        names.set(directory, info.name || directory);
      }
    }
  } catch {
    /* A cookie database is enough when profile metadata is absent. */
  }
  for (const entry of await entries(root)) {
    if (safeSegment(entry) && !names.has(entry)) {
      names.set(entry, entry);
    }
  }
  return [
    { directory: root, name: "Default" },
    ...Array.from(names, ([directory, name]) => ({
      directory: join(root, directory),
      name,
    })),
  ];
}

async function safariProfiles(root: string) {
  const stores = join(root, "../WebKit/WebsiteDataStore");
  const ids = (await entries(stores)).filter((id) =>
    /^[a-f0-9-]{36}$/i.test(id)
  );
  return [
    { directory: root, name: "Personal" },
    ...ids.map((id) => ({ directory: join(stores, id, "Cookies"), name: id })),
  ];
}

export async function discoverProfiles(
  source: BrowserSource,
  context = sourceEnvironment()
): Promise<SourceProfile[]> {
  const found = new Map<string, SourceProfile>();
  for (const root of sourceRoots(source, context)) {
    const candidates = await {
      chromium: chromiumProfiles,
      firefox: firefoxProfiles,
      safari: safariProfiles,
    }[source.engine](root);
    for (const profile of candidates) {
      const filenames = {
        chromium: ["Network/Cookies", "Cookies"],
        firefox: ["cookies.sqlite"],
        safari: ["Cookies.binarycookies"],
      }[source.engine];
      for (const file of filenames) {
        const database = join(profile.directory, file);
        if (!(await fileExists(database))) {
          continue;
        }
        if (!found.has(database)) {
          found.set(database, {
            ...profile,
            root,
            database,
            id: String(found.size + 1),
          });
        }
        break;
      }
    }
  }
  return [...found.values()];
}

// Opening the tray is not consent to inspect Safari's TCC-protected stores.
export async function discoverMenuProfiles(
  source: BrowserSource,
  context = sourceEnvironment()
): Promise<Pick<SourceProfile, "directory" | "name">[]> {
  if (source.engine === "safari") {
    return sourceRoots(source, context).map((directory) => ({
      directory,
      name: "Personal",
    }));
  }
  return await discoverProfiles(source, context);
}
