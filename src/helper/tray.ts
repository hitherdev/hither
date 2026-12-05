import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { isSea } from "node:sea";

import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import type { ExtensionConnection } from "../shared/extensions";
import type { Permissions } from "../shared/permissions";
import { notify } from "./consent-dialog";
import { extensionText } from "./extensions";
import type {
  LocalDispatch,
  LocalOutput,
  LocalMenuItem,
} from "./local-protocol";
import { privacyPermissionSchema } from "./local-protocol";
import { PrivacyWatcher } from "./privacy-watch";
import type { PrivacyPermission } from "./privacy-watch";
import { humanError } from "./prompt";
import type { Config } from "./state";
import { onSessionsChanged } from "./terminal/sessions";
import { trayIco, trayPng, trayTemplateTiff } from "./tray-icon";

export interface TrayStatus {
  state: LocalOutput<"status">["state"];
}
interface TrayHandle {
  refresh: () => void;
  extensions: (connections: ExtensionConnection[]) => void;
}
const noTray: TrayHandle = { refresh() {}, extensions() {} };
type MenuItem = LocalMenuItem;
type Connection = LocalOutput<"connections.list">["connections"][number];
const permissionRow = z.enum([
  "files",
  "terminal",
  "browser",
  "mcp",
  "desktop",
]);
function trayBinary(): string | null {
  const bundled = process.execPath.endsWith("Hither.app/Contents/MacOS/Hither");
  const here = isSea()
    ? bundled
      ? join(dirname(process.execPath), "../Resources")
      : dirname(process.execPath)
    : import.meta.dirname;
  const app = join(here, "tray/Hither.app/Contents/MacOS/Hither");
  if (existsSync(app)) {
    return app;
  }
  const named = join(
    here,
    "tray",
    platform() === "win32" ? "hither-tray.exe" : "hither-tray"
  );
  if (existsSync(named)) {
    return named;
  }
  const file = join(here, "tray", platform() === "win32" ? "tray.exe" : "tray");
  return existsSync(file) ? file : null;
}

function hasDesktop() {
  if (process.env.HITHER_NO_TRAY) {
    return false;
  }
  if (platform() !== "linux") {
    return true;
  }
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

export function startTray(
  config: Config,
  status: TrayStatus,
  dispatch: LocalDispatch
): TrayHandle {
  const binary = trayBinary();
  if (!binary || !hasDesktop()) {
    return noTray;
  }
  let tray: ChildProcess;
  try {
    tray = spawn(binary, ["--tooltip", `Hither · ${config.name}`], {
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch {
    return noTray;
  }
  tray.on("error", (error) => console.error("tray_failed", error));
  tray.stdin?.on("error", () => {});
  const send = (method: string, params: unknown) => {
    if (tray.stdin?.writable) {
      tray.stdin.write(`${JSON.stringify({ method, params })}\n`);
    }
  };
  let browser: MenuItem | undefined;
  let connections: Connection[] = [];
  let extensions: ExtensionConnection[] = [];
  let sessions: LocalOutput<"sessions.list">["sessions"] = [];
  let privacy: LocalOutput<"privacy.status"> = [];
  let update: UpdateStatus | undefined;
  // Unknown until the first connections.list answers.
  let notifyAgents: boolean | undefined;
  let rendered = "";
  let machineName = config.name;
  let displayedState = status.state;
  let generation = 0;
  const render = () => {
    const params = {
      items: menu(
        { ...config, name: machineName },
        { state: displayedState },
        connections,
        extensions,
        browser,
        sessions,
        privacy,
        update,
        notifyAgents
      ),
    };
    const serialized = JSON.stringify(params);
    if (serialized !== rendered) {
      rendered = serialized;
      send("setMenu", params);
    }
  };
  async function refresh() {
    const version = ++generation;
    const [
      nextBrowser,
      nextConnections,
      nextExtensions,
      nextSessions,
      nextStatus,
      nextPrivacy,
    ] = await Promise.allSettled([
      dispatch("browser.menu", {}),
      dispatch("connections.list", {}),
      dispatch("extensions.list", {}),
      dispatch("sessions.list", {}),
      dispatch("status", {}),
      dispatch("privacy.status", {}),
    ]);
    if (version !== generation) {
      return;
    }
    if (nextBrowser.status === "fulfilled") {
      browser = nextBrowser.value;
    }
    if (nextConnections.status === "fulfilled") {
      ({ connections, notifyAgents } = nextConnections.value);
    } else {
      notifyAgents = undefined;
      connections = [];
    }
    if (nextExtensions.status === "fulfilled") {
      extensions = nextExtensions.value.connections;
    } else {
      extensions = [];
    }
    if (nextSessions.status === "fulfilled") {
      ({ sessions } = nextSessions.value);
    }
    if (nextStatus.status === "fulfilled") {
      update = nextStatus.value;
      machineName = nextStatus.value.name;
      displayedState = nextStatus.value.state;
    } else {
      displayedState = status.state;
    }
    if (displayedState !== "connected") {
      connections = [];
      extensions = [];
    }
    privacy = nextPrivacy.status === "fulfilled" ? nextPrivacy.value : [];
    privacyWatcher.seed(privacy);
    render();
  }
  const requestRefresh = () => {
    void refresh().catch((error: unknown) =>
      console.error("tray_refresh_failed", error)
    );
  };
  const privacyWatcher = new PrivacyWatcher({
    readStatus: async () => await dispatch("privacy.status", {}),
    onChange: () => requestRefresh(),
    onGranted: (row) => {
      const hint =
        row.permission === "screen_recording"
          ? " If screenshots still fail, quit and reopen Hither."
          : "";
      void notify(`${row.title} permission granted.${hint}`).catch(
        (error: unknown) => console.error("privacy_grant_notice_failed", error)
      );
    },
  });
  const unsubscribe = onSessionsChanged(requestRefresh);
  tray.once("close", () => {
    generation++;
    privacyWatcher.stop();
    unsubscribe();
  });
  const lines = createInterface({ input: tray.stdout! });
  lines.on("line", (line) => {
    void handle(line)
      .catch(async (error: unknown) => {
        if (
          error instanceof Error &&
          error.message === "local_approval_denied"
        ) {
          return;
        }
        await notify(humanError(error, false));
      })
      .catch((error: unknown) => console.error("tray_action_failed", error));
  });
  async function handle(line: string) {
    const message = z
      .object({
        method: z.string(),
        params: z.object({ id: z.string().optional() }).optional(),
      })
      .parse(JSON.parse(line) as unknown);
    if (message.method === "ready") {
      send("setIcon", {
        base64:
          platform() === "darwin"
            ? trayTemplateTiff
            : platform() === "win32"
              ? trayIco
              : trayPng,
      });
      await refresh();
    }
    if (message.method === "menuRequested") {
      if (privacyWatcher.active) {
        void privacyWatcher
          .checkNow()
          .catch((error: unknown) =>
            console.error("privacy_watch_failed", error)
          );
      }
      await refresh();
    }
    if (message.method === "clicked" && message.params?.id) {
      try {
        await clicked(config, dispatch, message.params.id, (permission) => {
          if (platform() === "darwin") {
            privacyWatcher.watch(permission);
          }
        });
      } finally {
        await refresh();
      }
    }
  }
  return {
    refresh: requestRefresh,
    extensions(pending) {
      extensions = pending;
      requestRefresh();
    },
  };
}

function menu(
  config: Config,
  status: TrayStatus,
  connections: Connection[],
  extensions: ExtensionConnection[] = [],
  browser?: MenuItem,
  sessions: LocalOutput<"sessions.list">["sessions"] = [],
  privacy: LocalOutput<"privacy.status"> = [],
  update?: UpdateStatus,
  notifyAgents?: boolean
): MenuItem[] {
  const state = {
    connected: "Connected",
    connecting: "Offline",
    offline: "Offline. Reconnecting…",
    update_required: "Update required",
    stopped: "Offline",
    unpaired: "Not paired",
  }[status.state];
  const updates = updateMenu(update);
  const running = sessions.filter((s) => s.running);
  return [
    {
      title: `${status.state === "connected" ? "●" : "○"} Hither · ${state}`,
      enabled: updates.length > 0 || status.state === "offline",
      items: [
        ...(status.state === "offline"
          ? [{ id: "reconnect", title: "Reconnect now" }]
          : []),
        ...updates,
      ],
    },
    { title: config.name, enabled: false },
    { separator: true },
    { title: "AGENTS", enabled: false },
    ...connections.map((connection) => ({
      title: consentLabel(connection.agentName),
      items: [
        ...permissionMenu(connection),
        { separator: true },
        { id: `access:${connection.grantId}`, title: "Edit access…" },
        {
          id: `remove:${connection.grantId}`,
          title: `Remove ${consentLabel(connection.agentName)}`,
        },
      ],
    })),
    ...(connections.length
      ? []
      : [{ title: "No agents connected", enabled: false }]),
    ...extensionMenu(extensions),
    { separator: true },
    {
      title: `Running commands (${running.length})`,
      enabled: running.length > 0,
      items: running.map((session) => ({
        title: `${commandLabel(session.command)} · ${consentLabel(connections.find((c) => c.grantId === session.authority)?.agentName ?? "Agent")}`,
        items: [{ id: `kill:${session.id}`, title: "Stop command" }],
      })),
    },
    ...(browser ? [{ ...browser, title: "Browser sign-ins" }] : []),
    ...(privacy.length
      ? [{ title: "Privacy permissions", items: privacyMenu(privacy) }]
      : []),
    ...notifyMenuItem(status.state, notifyAgents),
    { separator: true },
    { id: "dashboard", title: "Open Hither…" },
    { id: "connect", title: "Connect another agent…" },
    { id: "quit", title: "Quit Hither" },
  ];
}

function notifyMenuItem(
  state: TrayStatus["state"],
  notifyAgents: boolean | undefined
): MenuItem[] {
  if (state !== "connected" || notifyAgents === undefined) {
    return [];
  }
  return [
    {
      id: `notify-agents:${notifyAgents ? "off" : "on"}`,
      title: "Notify agents",
      checked: notifyAgents,
    },
  ];
}

function privacyMenu(status: LocalOutput<"privacy.status">): MenuItem[] {
  const labels = {
    granted: "Granted",
    denied: "Not granted",
    not_required: "Not required",
    unknown: "Unknown",
  };
  return status.map((row) => ({
    title: `${row.title}: ${labels[row.state]}`,
    enabled:
      Boolean(row.settingsUrl) &&
      (row.state === "denied" || row.state === "unknown"),
    items: row.settingsUrl
      ? [{ id: `privacy:${row.permission}`, title: `Allow ${row.title}…` }]
      : [],
  }));
}
function commandLabel(command: string): string {
  const label = consentLabel(command).replaceAll(/\s+/g, " ").trim();
  return label.length > 60 ? `${label.slice(0, 59)}…` : label;
}
function permissionMenu(connection: Connection): MenuItem[] {
  const p = connection.permissions;
  const files = p.read !== "off" || p.write !== "off";
  return [
    {
      id: `permission:files:${connection.grantId}:${files ? "off" : "on"}`,
      title: "Files",
      checked: files,
    },
    {
      id: `permission:terminal:${connection.grantId}:${p.terminal === "off" ? "on" : "off"}`,
      title: "Terminal",
      checked: p.terminal !== "off",
      enabled: connection.expiresAt === null || platform() !== "win32",
    },
    {
      id: `permission:browser:${connection.grantId}:${p.browser ? "off" : "on"}`,
      title: "Browser",
      checked: p.browser,
    },
    {
      id: `permission:mcp:${connection.grantId}:${p.mcp ? "off" : "on"}`,
      title: "MCP servers",
      checked: p.mcp,
      enabled: connection.expiresAt === null,
    },
    {
      id: `permission:desktop:${connection.grantId}:${p.desktop ? "off" : "on"}`,
      title: "Desktop",
      checked: p.desktop,
      enabled: connection.expiresAt === null,
    },
  ];
}
async function clicked(
  config: Config,
  dispatch: LocalDispatch,
  id: string,
  onWatchPrivacy?: (permission: PrivacyPermission) => void
): Promise<void> {
  if (id === "reconnect") {
    await dispatch("connection.reconnect", {});
    return;
  }
  if (id === "update-check" || id === "update-restart") {
    await updateClicked(dispatch, id === "update-restart");
    return;
  }
  if (id.startsWith("browser:")) {
    await dispatch("browser.click", { id });
    return;
  }
  if (id.startsWith("permission:")) {
    await togglePermission(dispatch, id);
    return;
  }
  if (id.startsWith("extend:")) {
    const [, decision, connectionId] = z
      .tuple([z.literal("extend"), z.enum(["allow", "deny"]), z.uuid()])
      .parse(id.split(":"));
    await dispatch("extensions.decide", { connectionId, decision });
    return;
  }
  if (id === "notify-agents:on" || id === "notify-agents:off") {
    await dispatch("device.settings", {
      notifyAgents: id === "notify-agents:on",
    });
    return;
  }
  await simpleClick(config, dispatch, id, onWatchPrivacy);
}
async function simpleClick(
  config: Config,
  dispatch: LocalDispatch,
  id: string,
  onWatchPrivacy?: (permission: PrivacyPermission) => void
): Promise<void> {
  if (id.startsWith("kill:")) {
    await dispatch("sessions.kill", { sessionId: id.slice(5) });
    return;
  }
  if (id.startsWith("remove:")) {
    await dispatch("connections.revoke", { grantId: id.slice(7) });
    return;
  }
  if (id.startsWith("access:")) {
    const grantId = z.uuid().parse(id.slice(7));
    openUrl(
      `${config.url}/dashboard?pane=agents&item=${grantId}#connection-${grantId}`
    );
    return;
  }
  if (id.startsWith("privacy:")) {
    await openPrivacySetting(dispatch, id.slice(8), onWatchPrivacy);
    return;
  }
  if (id === "quit") {
    await dispatch("helper.quit", {});
    return;
  }
  if (id === "dashboard") {
    openUrl(`${config.url}/dashboard`);
  }
  if (id === "connect") {
    openUrl(`${config.url}/docs/apps`);
  }
}

async function openPrivacySetting(
  dispatch: LocalDispatch,
  rawPermission: string,
  onWatchPrivacy?: (permission: PrivacyPermission) => void
): Promise<void> {
  const permission = privacyPermissionSchema.parse(rawPermission);
  const row = (await dispatch("privacy.status", {})).find(
    (item) => item.permission === permission
  );
  if (row?.settingsUrl) {
    openUrl(row.settingsUrl);
    onWatchPrivacy?.(permission);
  }
}
async function togglePermission(
  dispatch: LocalDispatch,
  id: string
): Promise<void> {
  const [, row, grantId, chosen] = z
    .tuple([
      z.literal("permission"),
      permissionRow,
      z.uuid(),
      z.enum(["on", "off"]),
    ])
    .parse(id.split(":"));
  const { connections } = await dispatch("connections.list", {});
  const connection = connections.find((c) => c.grantId === grantId);
  if (!connection) {
    throw new Error("connection_inactive");
  }
  await dispatch("connections.permissions", {
    grantId,
    permissions: selected(connection.permissions, row, chosen === "on"),
  });
}
function selected(
  p: Permissions,
  row: z.infer<typeof permissionRow>,
  enabled: boolean
): Permissions {
  if (row === "files") {
    const scope = enabled ? "all" : "off";
    return { ...p, read: scope, write: scope };
  }
  if (row === "terminal") {
    return {
      ...p,
      terminal: enabled
        ? p.terminal === "off"
          ? "sandboxed"
          : p.terminal
        : "off",
    };
  }
  return { ...p, [row]: enabled };
}
function extensionMenu(connections: ExtensionConnection[]): MenuItem[] {
  return connections.map((connection) => ({
    title: extensionText(connection),
    items: [
      {
        id: `extend:allow:${connection.connectionId}`,
        title: "Allow lasting access",
      },
      ...(connection.requestedAt === null
        ? []
        : [{ id: `extend:deny:${connection.connectionId}`, title: "No" }]),
    ],
  }));
}
function openUrl(url: string): void {
  if (platform() === "win32") {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Start-Process -FilePath ([Console]::In.ReadToEnd())",
      ],
      {
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
        detached: true,
      }
    );
    child.stdin?.on("error", (error) =>
      console.error("open_url_failed", error)
    );
    child.stdin?.end(url);
    child
      .on("error", (error) => console.error("open_url_failed", error))
      .unref();
    return;
  }
  const command = platform() === "darwin" ? "open" : "xdg-open";
  spawn(command, [url], { stdio: "ignore", detached: true })
    .on("error", (error) => console.error("open_url_failed", error))
    .unref();
}

type UpdateStatus = Pick<LocalOutput<"status">, "updateStaged" | "appVersion">;
function updateMenu(update?: UpdateStatus): MenuItem[] {
  if (!update?.appVersion) {
    return [];
  }
  return [
    { title: `Hither ${update.appVersion}`, enabled: false },
    {
      id: update.updateStaged ? "update-restart" : "update-check",
      title: update.updateStaged ? "Restart to update" : "Check for updates",
    },
  ];
}
async function updateClicked(
  dispatch: LocalDispatch,
  restart: boolean
): Promise<void> {
  if (restart) {
    await dispatch("update.restart", {});
    return;
  }
  const result = await dispatch("update.check", {});
  const notices = {
    current: "Hither is up to date",
    ready: "Update ready, choose Restart to update",
    busy: "Hither is busy. Wait until calls and Terminal sessions finish and Hither has been idle for five minutes, then check again.",
    scheduled: "The next update check is scheduled. Try again later.",
  };
  await notify(notices[result]);
}
