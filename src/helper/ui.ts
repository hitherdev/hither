import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { platform } from "node:os";
import { createInterface } from "node:readline";

import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import type { ExtensionConnection } from "../shared/extensions";
import { agentIcon, serviceIcon } from "./brand";
import {
  onBrowserControlChanged,
  setBrowserAgentNames,
} from "./browser/control";
import { notify } from "./consent-dialog";
import { extensionText } from "./extensions";
import type { LocalDispatch, LocalOutput } from "./local-protocol";
import { permissionRow, privacyPermissionSchema } from "./local-protocol";
import { serverArtwork } from "./mcp";
import {
  desktopController,
  desktopPaused,
  onDesktopControlChanged,
  resumeDesktop,
  setAgentNames,
  setIndicator,
  stopDesktop,
} from "./plugins/desktop-control";
import { PrivacyWatcher } from "./privacy-watch";
import { humanError } from "./prompt";
import { uiExecutable } from "./release";
import type { Config } from "./state";
import { listLocalSessions, onSessionsChanged } from "./terminal/sessions";

export interface UiStatus {
  state: LocalOutput<"status">["state"];
}
export interface UiHandle {
  /** Something local changed: re-render now, with no network request. */
  local: () => void;
  /** Remote rows may be stale: fetch them once, if connected. */
  remote: () => void;
  extensions: (connections: ExtensionConnection[]) => void;
  open: () => void;
}
let opener: (() => void) | undefined;
/** Shows the window of the running helper; false when it runs headless. */
export function openUi(): boolean {
  opener?.();
  return opener !== undefined;
}
const noUi: UiHandle = {
  local() {},
  remote() {},
  extensions() {},
  open() {},
};
type Connection = LocalOutput<"connections.list">["connections"][number];
interface Action {
  icon?: string;
  checked?: boolean;
  id: string;
  label: string;
}
interface Item {
  icon?: string;
  png?: number[];
  id: string;
  title: string;
  detail?: string;
  diagnostic?: boolean;
  source?: string;
  sourceIcon?: string;
  toolIds?: string[];
  actions: Action[];
}
const incoming = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), protocol: z.literal(1) }),
  z.object({
    type: z.literal("intent"),
    intent: z.enum([
      "stop",
      "resume",
      "action",
      "open-browser",
      "return-browser",
      "quit",
    ]),
    target: z.string().max(8192).optional(),
  }),
  z.object({ type: z.literal("indicator"), visible: z.boolean() }),
  z.object({ type: z.literal("tray"), shown: z.boolean() }),
  z.object({ type: z.literal("closed") }),
]);

function hasDesktop(): boolean {
  if (process.env.HITHER_NO_TRAY) {
    return false;
  }
  return (
    platform() !== "linux" ||
    Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  );
}

function stopNow(): void {
  stopDesktop().catch((error: unknown) => {
    console.error("desktop_stop_failed", error);
  });
}

/**
 * Runs the native window, tray and Stop UI as a child with pipes. The child
 * holds no permissions: it shows the view the helper sends and reports what
 * the person pressed. If it exits while an agent controls the desktop,
 * control pauses until the person resumes it.
 */
export function startUi(
  config: Config,
  status: UiStatus,
  dispatch: LocalDispatch
): UiHandle {
  const binary = uiExecutable();
  if (!binary || !hasDesktop()) {
    return noUi;
  }
  let child: ChildProcess | undefined;
  let ready = false;
  let trayShown = false;
  let overlayAvailable: boolean | undefined;
  let restarts = 0;
  let startedAt = 0;
  let stopped = false;
  let rendered = "";
  let machineName = config.name;
  let connections: Connection[] = [];
  let agentsFailed = false;
  let notifyAgents: boolean | undefined;
  let account: LocalOutput<"connections.list">["account"] = null;
  let extensions: ExtensionConnection[] = [];
  let privacy: LocalOutput<"privacy.status"> = [];
  let browser: Item | undefined;
  let mcp: Item[] = [];
  let update: Pick<LocalOutput<"status">, "updateStaged" | "appVersion"> = {
    updateStaged: false,
    appVersion: null,
  };
  let remoteRead: Promise<void> | undefined;
  let remoteAgain = false;
  let remoteAt = 0;

  const send = (message: unknown) => {
    if (child?.stdin?.writable) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  };
  // Stop is reachable from a tray a host displays, or the on-screen indicator.
  // The indicator's availability is known after it first shows, so wait for it.
  let indicatorWaiters: (() => void)[] = [];
  setIndicator(async () => {
    if (ready && !trayShown && overlayAvailable === undefined) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        indicatorWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return ready && (trayShown || overlayAvailable === true);
  });

  function view() {
    const online = status.state === "connected";
    return {
      machine: consentLabel(machineName),
      agentsFailed,
      checkingAgents: remoteAt === 0,
      status: stateLabel(status.state),
      online,
      controller: displayLabel(desktopController()?.name, 40),
      desktopPaused: desktopPaused(),
      attention: [
        ...stateItems(status.state, update.updateStaged),
        ...(online ? extensions.map(extensionItem) : []),
        ...privacyItems(privacy),
      ],
      agents: online ? connections.map(agentItem) : [],
      commands: commandItems(connections),
      browser: browser ?? null,
      mcp,
      settings: settingsActions(
        update.appVersion,
        online ? notifyAgents : undefined,
        online ? account : null
      ),
    };
  }

  const render = () => {
    const message = { type: "view", view: view() };
    const serialized = JSON.stringify(message);
    if (ready && serialized !== rendered) {
      rendered = serialized;
      send(message);
    }
  };

  async function readRemote(): Promise<void> {
    const [list, pending, current] = await Promise.allSettled([
      dispatch("connections.list", {}),
      dispatch("extensions.list", {}),
      dispatch("status", {}),
    ]);
    // Rows read across a disconnect may be stale; the next connect rereads.
    if (status.state !== "connected") {
      return;
    }
    agentsFailed = list.status === "rejected";
    if (list.status === "fulfilled") {
      ({ connections, notifyAgents, account } = list.value);
      const named = connections.map((c): [string, string] => [
        c.grantId,
        consentLabel(c.agentName),
      ]);
      setAgentNames(named);
      setBrowserAgentNames(named);
    }
    if (pending.status === "fulfilled") {
      extensions = pending.value.connections;
    }
    if (current.status === "fulfilled") {
      machineName = current.value.name;
      update = current.value;
    }
    remoteAt = list.status === "fulfilled" ? Date.now() : 0;
    render();
  }
  /** Reads remote rows once; a change during a read queues one more read. */
  const remote = async (): Promise<void> => {
    if (status.state !== "connected") {
      render();
      return;
    }
    if (remoteRead) {
      remoteAgain = true;
      await remoteRead;
      return;
    }
    remoteRead = (async () => {
      do {
        remoteAgain = false;
        try {
          await readRemote();
        } catch (error) {
          console.error("ui_refresh_failed", error);
        }
      } while (remoteAgain);
      remoteRead = undefined;
    })();
    await remoteRead;
  };
  const refreshRemote = () => {
    remote().catch((error: unknown) => {
      console.error("ui_refresh_failed", error);
    });
  };
  /** Reads local readiness on open; opening never installs or prompts. */
  async function readLocal(): Promise<void> {
    const [nextPrivacy, menu, current, servers] = await Promise.allSettled([
      dispatch("privacy.status", {}),
      dispatch("browser.menu", {}),
      dispatch("status", {}),
      // Reads configuration files only; starts and contacts no server.
      dispatch("mcp.list", {}),
    ]);
    if (servers.status === "fulfilled") {
      mcp = servers.value.map(mcpItem);
    }
    privacy = nextPrivacy.status === "fulfilled" ? nextPrivacy.value : [];
    privacyWatcher.seed(privacy);
    if (menu.status === "fulfilled") {
      setBrowser(menu.value);
    }
    if (current.status === "fulfilled") {
      update = current.value;
    }
    render();
  }
  const setBrowser = (menu: LocalOutput<"browser.menu">) => {
    browser = browserItem(menu);
  };
  /** Control of the agent browser changed: reread only its row. */
  async function readBrowser(): Promise<void> {
    setBrowser(await dispatch("browser.menu", {}));
    render();
  }

  const privacyWatcher = new PrivacyWatcher({
    readStatus: async () => await dispatch("privacy.status", {}),
    onChange: () => {
      readLocal().catch((error: unknown) => {
        console.error("ui_refresh_failed", error);
      });
    },
    onGranted: (row) => {
      const hint =
        row.permission === "screen_recording"
          ? " If screenshots still fail, quit and reopen Hither."
          : "";
      notify(`${row.title} permission granted.${hint}`).catch(
        (error: unknown) => {
          console.error("privacy_grant_notice_failed", error);
        }
      );
    },
  });
  // The UI lives as long as the helper; these never unsubscribe.
  onSessionsChanged(render);
  onDesktopControlChanged(render);
  onBrowserControlChanged(() => {
    readBrowser().catch((error: unknown) => {
      console.error("ui_refresh_failed", error);
    });
  });

  function launch(): void {
    ready = false;
    trayShown = false;
    overlayAvailable = undefined;
    rendered = "";
    startedAt = Date.now();
    let launched: ChildProcess;
    try {
      launched = spawn(binary!, [], { stdio: ["pipe", "pipe", "inherit"] });
    } catch (error) {
      console.error("ui_failed", error);
      return;
    }
    child = launched;
    launched.on("error", (error) => console.error("ui_failed", error));
    launched.stdin?.on("error", () => {});
    const lines = createInterface({ input: launched.stdout! });
    lines.on("line", (line) => receive(line));
    launched.once("close", () => {
      if (child !== launched) {
        return;
      }
      child = undefined;
      ready = false;
      // Without the UI nobody can see or stop desktop control.
      if (desktopController()) {
        stopNow();
      }
      if (stopped) {
        return;
      }
      if (Date.now() - startedAt > 60_000) {
        restarts = 0;
      }
      if (restarts < 3) {
        restarts++;
        setTimeout(launch, 2000 * restarts).unref();
      }
    });
  }

  /** Ends control when no Stop control remains visible. */
  const indicatorChanged = () => {
    if (!trayShown && overlayAvailable !== true && desktopController()) {
      stopNow();
    }
  };

  function receive(line: string): void {
    let message: z.infer<typeof incoming>;
    try {
      message = incoming.parse(JSON.parse(line));
    } catch {
      return;
    }
    if (message.type === "intent") {
      handleIntent(message.intent, message.target);
    } else if (message.type === "ready") {
      ready = true;
      render();
      readLocal().catch((error: unknown) => {
        console.error("ui_refresh_failed", error);
      });
      refreshRemote();
    } else if (message.type === "tray") {
      trayShown = message.shown;
      indicatorChanged();
    } else if (message.type === "indicator") {
      overlayAvailable = message.visible;
      const waiting = indicatorWaiters;
      indicatorWaiters = [];
      for (const wake of waiting) {
        wake();
      }
      indicatorChanged();
    }
  }

  function handleIntent(name: string, target?: string): void {
    // Stop runs before anything else, without waiting on the network.
    if (name === "stop") {
      stopNow();
      return;
    }
    if (name === "action" && target) {
      void windowAction(target);
      return;
    }
    intent(name)
      .catch(async (error: unknown) => {
        await notify(humanError(error, false));
      })
      .catch((error: unknown) => {
        console.error("ui_action_failed", error);
      });
  }

  /**
   * Runs one pressed row. The window shows it as working until this answers,
   * which is after the view reflects the result, and shows `notice` in place.
   */
  async function windowAction(target: string): Promise<void> {
    let notice: string | null = null;
    try {
      if (target !== "refresh") {
        notice =
          (await clicked(config, dispatch, target, (permission) => {
            if (platform() === "darwin") {
              privacyWatcher.watch(permission);
            }
          })) ?? null;
      }
    } catch (error) {
      if (
        !(error instanceof Error && error.message === "local_approval_denied")
      ) {
        notice = humanError(error, false);
      }
    }
    try {
      if (target.startsWith("mcp:") || target.startsWith("browser:")) {
        await readLocal();
      } else {
        await remote();
      }
    } catch (error) {
      console.error("ui_refresh_failed", error);
    }
    send({ type: "done", target, notice });
  }

  async function intent(name: string): Promise<void> {
    if (name === "resume") {
      resumeDesktop();
      return;
    }
    if (name === "quit") {
      stopped = true;
      await dispatch("helper.quit", {});
      return;
    }
    if (name === "open-browser") {
      await dispatch("browser.control", { action: "open" });
      return;
    }
    if (name === "return-browser") {
      await dispatch("browser.control", { action: "return" });
      await readLocal();
    }
  }

  launch();
  opener = () => handle.open();
  process.once("exit", () => {
    stopped = true;
    child?.kill();
  });
  const handle: UiHandle = {
    local: render,
    remote: refreshRemote,
    extensions(pending) {
      // A notice carries only pending requests; update them now.
      extensions = pending;
      render();
    },
    open() {
      if (Date.now() - remoteAt > 60_000) {
        refreshRemote();
      }
      readLocal().catch((error: unknown) => {
        console.error("ui_refresh_failed", error);
      });
      send({ type: "open" });
    },
  };
  return handle;
}

function stateLabel(state: UiStatus["state"]): string {
  return {
    connected: "Online",
    connecting: "Connecting…",
    offline: "Offline. Reconnecting…",
    update_required: "Update required",
    stopped: "Offline",
    unpaired: "Not set up",
  }[state];
}

function stateItems(state: UiStatus["state"], staged: boolean): Item[] {
  const items: Item[] = [];
  if (state === "offline") {
    items.push({
      id: "offline",
      title: "Hither is offline",
      actions: [{ id: "reconnect", label: "Reconnect now" }],
    });
  }
  if (staged) {
    items.push({
      id: "update",
      title: "An update is ready",
      actions: [{ id: "update-restart", label: "Restart to update" }],
    });
  } else if (state === "update_required") {
    items.push({
      id: "update",
      title: "Hither needs an update",
      actions: [{ id: "update-check", label: "Check for updates" }],
    });
  }
  return items;
}

function extensionItem(connection: ExtensionConnection): Item {
  return {
    id: `extend-${connection.connectionId}`,
    title: extensionText(connection),
    actions: [
      {
        id: `extend:allow:${connection.connectionId}`,
        label: "Allow lasting access",
      },
      ...(connection.requestedAt === null
        ? []
        : [{ id: `extend:deny:${connection.connectionId}`, label: "No" }]),
    ],
  };
}

function privacyItems(rows: LocalOutput<"privacy.status">): Item[] {
  return rows
    .filter(
      (row) =>
        row.settingsUrl !== undefined &&
        (row.state === "denied" || row.state === "unknown")
    )
    .map((row) => ({
      id: `privacy-${row.permission}`,
      title: `${row.title} is off`,
      actions: [{ id: `privacy:${row.permission}`, label: "Open settings" }],
    }));
}

const mcpDetail: Record<LocalOutput<"mcp.list">[number]["state"], string> = {
  ready: "Agents with MCP access can use it",
  off: "Off in Hither",
  disabled_in_source: "Switched off in its app",
  needs_selection: "Approval needed",
  reconfirm: "Sign-in changed · approve again",
  missing_command: "Command missing",
  unsupported: "Connection type not supported",
  malformed: "Check the settings in the source app",
  project_scoped: "Project only",
};

/** One MCP row: where it was found, whether agents can use it, and the switch. */
function mcpItem(row: LocalOutput<"mcp.list">[number]): Item {
  const actions: Action[] = [];
  if (row.state === "ready" || row.state === "missing_command") {
    actions.push({ id: `mcp:off:${row.id}`, label: "Turn off" });
  } else if (
    row.state === "off" ||
    row.state === "needs_selection" ||
    row.state === "reconfirm"
  ) {
    actions.push({
      id: `mcp:on:${row.id}`,
      label: row.endpoint ? "Allow on this machine" : "Turn on",
    });
  }
  if (row.state === "off") {
    actions.push({ id: `mcp:forget:${row.id}`, label: "Forget" });
  }
  const found = row.sources.map((source) => consentLabel(source)).join(" · ");
  const png = serverArtwork(row.id);
  return {
    id: `mcp-${row.id}`,
    png,
    icon: serviceIcon(row.name, row.endpoint),
    diagnostic: !["ready", "off"].includes(row.state),
    title: displayLabel(
      row.endpoint ? `${row.name} · ${row.endpoint}` : row.name,
      60
    ),
    source: found,
    sourceIcon: agentIcon(found),
    detail: row.state === "ready" ? "" : mcpDetail[row.state],
    actions,
  };
}

function agentItem(connection: Connection): Item {
  return {
    id: connection.grantId,
    title: consentLabel(connection.agentName),
    icon: agentIcon(connection.agentName),
    detail: accessSummary(connection),
    ...(connection.mcpServers
      ? { toolIds: connection.mcpServers.map((id) => `mcp-${id}`) }
      : {}),
    actions: agentActions(connection),
  };
}

/** Running Terminal sessions are local facts: shown with no network read. */
function commandItems(connections: Connection[]): Item[] {
  return listLocalSessions()
    .filter((session) => session.running)
    .map((session) => ({
      id: session.id,
      title: commandLabel(session.command),
      detail: consentLabel(
        connections.find((c) => c.grantId === session.authority)?.agentName ??
          "Agent"
      ),
      actions: [{ id: `kill:${session.id}`, label: "Stop command" }],
    }));
}

function settingsActions(
  version: string | null,
  notifyAgents: boolean | undefined,
  account: LocalOutput<"connections.list">["account"]
): Action[] {
  const actions: Action[] = [
    { id: "setup", label: "Enter setup code" },
    { id: "dashboard", label: "Open dashboard" },
    { id: "connect", label: "How to connect an AI app" },
  ];
  // What the managing account may give other agents; asked here, item by item.
  if (account) {
    actions.push({
      id: "sharing-change",
      label: `Change what ${displayLabel(account.email, 40)} can share`,
    });
    if (account.sharing) {
      actions.push({ id: "sharing-stop", label: "Stop remote approvals" });
    }
  }
  if (version !== null) {
    actions.push({
      id: "update-check",
      label: `Check for updates (${version})`,
    });
  }
  if (notifyAgents !== undefined) {
    actions.push({
      id: `notify-agents:${notifyAgents ? "off" : "on"}`,
      label: notifyAgents ? "Stop notifying agents" : "Notify agents",
    });
  }
  return actions;
}

function accessSummary(connection: Connection): string {
  const details: string[] = [];
  if (connection.expiresAt !== null) {
    details.push(`Until ${new Date(connection.expiresAt).toLocaleString()}`);
  }
  if (connection.grantedBy) {
    details.push(`Shared by ${consentLabel(connection.grantedBy)}`);
  }
  return details.join(" · ");
}

function agentActions(connection: Connection): Action[] {
  const p = connection.permissions;
  const on = {
    files: p.read !== "off" || p.write !== "off",
    terminal: p.terminal !== "off",
    browser: p.browser,
    mcp: p.mcp,
    desktop: p.desktop,
  };
  const labels = permissionLabels(p);
  // Show the current scope when on and the scope the switch would enable when off.
  const toggles = (Object.keys(on) as (keyof typeof on)[])
    .filter(
      (row) =>
        on[row] ||
        connection.expiresAt === null ||
        row === "files" ||
        row === "browser"
    )
    .map((row) => ({
      id: `permission:${row}:${connection.grantId}:${on[row] ? "off" : "on"}`,
      label: labels[row],
      checked: on[row],
      icon: {
        files: "ui-folder",
        terminal: "ui-terminal",
        browser: "ui-globe",
        desktop: "ui-monitor",
        mcp: "ui-wrench",
      }[row],
    }));
  return [
    ...toggles,
    { id: `access:${connection.grantId}`, label: "Folder settings…" },
    { id: `remove:${connection.grantId}`, label: "Remove access…" },
  ];
}

function browserItem(menu: LocalOutput<"browser.menu">): Item {
  const flat: Action[] = [];
  const walk = (items: LocalOutput<"browser.menu">[]) => {
    for (const item of items) {
      if (item.id && item.title) {
        flat.push({
          id: item.id,
          icon: item.icon,
          label: consentLabel(item.title),
        });
      }
      if (item.items) {
        walk(item.items);
      }
    }
  };
  walk(menu.items ?? []);
  // Lines without an action are facts: what agents use, then who holds it.
  const [summary, ...facts] = (menu.items ?? []).filter(
    (item) => item.id === undefined && !item.items && Boolean(item.title)
  );
  return {
    id: "browser",
    title: consentLabel(summary?.title ?? "Agent browser"),
    icon: summary?.icon,
    ...(facts.length > 0
      ? {
          detail: facts
            .map((item) => displayLabel(item.title ?? "", 80))
            .join(" · "),
        }
      : {}),
    actions: flat,
  };
}

/** One visible line, at most `max` characters, with hidden characters shown. */
function displayLabel(value: string, max: number): string;
function displayLabel(value: string | undefined, max: number): string | null;
function displayLabel(value: string | undefined, max: number): string | null {
  if (value === undefined) {
    return null;
  }
  const label = Array.from(
    new Intl.Segmenter().segment(
      consentLabel(value).replaceAll(/\s+/g, " ").trim()
    ),
    (part) => part.segment
  );
  return label.length > max
    ? `${label.slice(0, max - 1).join("")}…`
    : label.join("");
}

function commandLabel(command: string): string {
  return displayLabel(command, 60);
}

/** A returned string tells the person how it went. */
type Click = (id: string) => Promise<unknown>;

/** Each tray or window action id maps to one local operation. */
function clickHandlers(
  config: Config,
  dispatch: LocalDispatch,
  onWatchPrivacy: (permission: z.infer<typeof privacyPermissionSchema>) => void
): [string, Click][] {
  const open = (path: string) => async () => {
    openUrl(`${config.url}${path}`);
  };
  return [
    ["reconnect", async () => await dispatch("connection.reconnect", {})],
    ["update-check", async () => await updateClicked(dispatch, false)],
    ["update-restart", async () => await updateClicked(dispatch, true)],
    ["dashboard", open("/dashboard")],
    ["sharing-change", async () => await dispatch("sharing.change", {})],
    ["sharing-stop", async () => await dispatch("sharing.stop", {})],
    ["connect", open("/docs/apps")],
    ["setup", async () => await dispatch("setup.connect", {})],
    ["browser:", async (id) => await dispatch("browser.click", { id })],
    [
      "mcp:",
      async (id) => {
        const [, choice, server] = z
          .tuple([
            z.literal("mcp"),
            z.enum(["on", "off", "forget"]),
            z.string().min(1),
          ])
          .parse(id.split(":"));
        await (choice === "forget"
          ? dispatch("mcp.forget", { server })
          : dispatch("mcp.set", { server, enabled: choice === "on" }));
      },
    ],
    [
      "permission:",
      async (id) => {
        const [, row, grantId, chosen] = z
          .tuple([
            z.literal("permission"),
            permissionRow,
            z.uuid(),
            z.enum(["on", "off"]),
          ])
          .parse(id.split(":"));
        await dispatch("connections.permissions", {
          grantId,
          row,
          enabled: chosen === "on",
        });
      },
    ],
    [
      "extend:",
      async (id) => {
        const [, decision, connectionId] = z
          .tuple([z.literal("extend"), z.enum(["allow", "deny"]), z.uuid()])
          .parse(id.split(":"));
        await dispatch("extensions.decide", { connectionId, decision });
      },
    ],
    [
      "notify-agents:",
      async (id) =>
        await dispatch("device.settings", {
          notifyAgents: id === "notify-agents:on",
        }),
    ],
    [
      "kill:",
      async (id) => await dispatch("sessions.kill", { sessionId: id.slice(5) }),
    ],
    [
      "remove:",
      async (id) =>
        await dispatch("connections.revoke", {
          grantId: id.slice(7),
          confirmed: true,
        }),
    ],
    [
      "access:",
      async (id) => {
        const grantId = z.uuid().parse(id.slice(7));
        openUrl(
          `${config.url}/dashboard?pane=agents&item=${grantId}#connection-${grantId}`
        );
      },
    ],
    [
      "privacy:",
      async (id) => {
        const permission = privacyPermissionSchema.parse(id.slice(8));
        const row = (await dispatch("privacy.status", {})).find(
          (item) => item.permission === permission
        );
        if (row?.settingsUrl !== undefined) {
          openUrl(row.settingsUrl);
          onWatchPrivacy(permission);
        }
      },
    ],
  ];
}

async function clicked(
  config: Config,
  dispatch: LocalDispatch,
  id: string,
  onWatchPrivacy: (permission: z.infer<typeof privacyPermissionSchema>) => void
): Promise<string | undefined> {
  const handler = clickHandlers(config, dispatch, onWatchPrivacy).find(
    ([key]) => (key.endsWith(":") ? id.startsWith(key) : id === key)
  );
  if (!handler) {
    throw new Error("ui_action_unknown");
  }
  const outcome = await handler[1](id);
  return typeof outcome === "string" ? outcome : undefined;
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

async function updateClicked(
  dispatch: LocalDispatch,
  restart: boolean
): Promise<string> {
  if (restart) {
    await dispatch("update.restart", {});
    return "Restarting…";
  }
  const result = await dispatch("update.check", {});
  const notices = {
    current: "Hither is up to date.",
    ready: "An update is ready. Choose Restart to update.",
    busy: "The update installs when your agents finish their work.",
    scheduled: "The next update check is scheduled. Try again later.",
  };
  return notices[result];
}

function permissionLabels(p: Connection["permissions"]) {
  return {
    files:
      p.read !== "off" && p.write === "off"
        ? "Read files"
        : "Read and edit files",
    terminal:
      p.terminal === "full" || platform() === "win32"
        ? "Run any command"
        : "Run limited commands",
    browser: "Use the AI browser and its sign-ins",
    mcp: "Use tools with saved sign-ins",
    desktop: "See the screen and control apps",
  };
}
