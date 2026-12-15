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
interface Notice {
  tone: "info" | "success" | "error";
  text: string;
}
interface Action {
  icon?: string;
  checked?: boolean;
  id: string;
  label: string;
  detail?: string;
}
interface Item {
  icon?: string;
  png?: number[];
  id: string;
  title: string;
  detail?: string;
  summary?: string;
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
      "setup-code",
      "dismiss-notice",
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
  let windowOpen = false;
  let trayShown = false;
  let overlayAvailable: boolean | undefined;
  let restarts = 0;
  let startedAt = 0;
  let stopped = false;
  let rendered = "";
  let machineName = config.name;
  let connections: Connection[] = [];
  let loadingAgents = true;
  let agentsFailed = false;
  let notifyAgents: boolean | undefined;
  let account: LocalOutput<"connections.list">["account"] = null;
  let extensions: ExtensionConnection[] = [];
  let privacy: LocalOutput<"privacy.status"> = [];
  let browser: Item | undefined;
  let mcp: Item[] = [];
  let notice: Notice | null = null;
  const pendingActions = new Set<string>();
  let update: Pick<LocalOutput<"status">, "updateStaged" | "appVersion"> = {
    updateStaged: false,
    appVersion: null,
  };
  let remoteRead: Promise<void> | undefined;
  let remoteAgain = false;
  let remoteAt = 0;
  let localRead: Promise<void> | undefined;
  let localAgain = false;
  let localGen = 0;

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
      version: update.appVersion,
      agentsFailed,
      checkingAgents: online && loadingAgents,
      status: stateLabel(status.state),
      online,
      controller: displayLabel(desktopController()?.name, 40),
      desktopPaused: desktopPaused(),
      pending: [...pendingActions],
      notice,
      attention: [
        ...stateItems(status.state, update.updateStaged),
        ...(online ? extensions.map(extensionItem) : []),
        ...privacyItems(privacy),
      ],
      // Preserve last-known agents across brief disconnects so the open page stays intact.
      agents: connections.map(agentItem),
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

  async function surfaceNotice(
    tone: Notice["tone"],
    text: string
  ): Promise<void> {
    if (windowOpen && ready) {
      notice = { tone, text };
      render();
      return;
    }
    await notify(text);
  }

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
    loadingAgents = false;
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
    if (list.status === "fulfilled") {
      remoteAt = Date.now();
    }
    render();
  }
  /** Reads remote rows once; a change during a read queues one more read. */
  const remote = () => {
    if (status.state !== "connected") {
      render();
      return;
    }
    if (remoteRead) {
      remoteAgain = true;
      return;
    }
    if (remoteAt === 0 && !agentsFailed) {
      loadingAgents = true;
      render();
    }
    remoteRead = readRemote()
      .catch((error: unknown) => {
        loadingAgents = false;
        console.error("ui_refresh_failed", error);
      })
      .finally(() => {
        remoteRead = undefined;
        if (remoteAgain) {
          remoteAgain = false;
          remote();
        }
      });
  };
  /** Reads local readiness once, discarding stale overlapping results. */
  async function runLocal(): Promise<void> {
    const gen = ++localGen;
    const [nextPrivacy, menu, current, servers] = await Promise.allSettled([
      dispatch("privacy.status", {}),
      dispatch("browser.menu", {}),
      dispatch("status", {}),
      // Reads configuration files only; starts and contacts no server.
      dispatch("mcp.list", {}),
    ]);
    if (gen !== localGen) {
      return;
    }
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
  async function readLocal(): Promise<void> {
    if (localRead) {
      localAgain = true;
      await localRead;
      return;
    }
    localRead = runLocal()
      .catch((error: unknown) => {
        console.error("ui_refresh_failed", error);
      })
      .finally(() => {
        localRead = undefined;
        if (localAgain) {
          localAgain = false;
          void readLocal();
        }
      });
    await localRead;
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
      void readLocal();
    },
    onGranted: (row) => {
      const hint =
        row.permission === "screen_recording"
          ? " If screenshots still fail, quit and reopen Hither so macOS applies it."
          : "";
      surfaceNotice("success", `${row.title} enabled.${hint}`).catch(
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
    windowOpen = false;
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
      windowOpen = false;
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
      void readLocal();
      remote();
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
    } else if (message.type === "closed") {
      windowOpen = false;
    }
  }

  function handleIntent(name: string, target?: string): void {
    // Stop runs before anything else, without waiting on the network.
    if (name === "stop") {
      stopNow();
      return;
    }
    if (name === "dismiss-notice") {
      notice = null;
      render();
      return;
    }
    const pendingKey =
      name === "action" && target
        ? target
        : name === "setup-code"
          ? "setup-code"
          : undefined;
    if (pendingKey && pendingActions.has(pendingKey)) {
      return;
    }
    if (pendingKey) {
      pendingActions.add(pendingKey);
      notice = null;
      render();
    }
    void runIntent(name, target, pendingKey);
  }

  async function runIntent(
    name: string,
    target: string | undefined,
    pendingKey: string | undefined
  ): Promise<void> {
    try {
      await intent(name, target);
    } catch (error: unknown) {
      if (
        !(error instanceof Error && error.message === "local_approval_denied")
      ) {
        try {
          await surfaceNotice("error", humanError(error, false));
        } catch (noticeError: unknown) {
          console.error("ui_action_failed", noticeError);
        }
      }
    } finally {
      if (pendingKey) {
        pendingActions.delete(pendingKey);
        render();
      }
    }
  }

  async function intent(name: string, target?: string): Promise<void> {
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
    if (name === "setup-code" && target) {
      const { accepted } = await dispatch("setup.connect", { code: target });
      if (accepted) {
        remote();
        await surfaceNotice("success", "Connected. Your AI app is ready.");
      }
      return;
    }
    if (name === "action" && target) {
      await runAction(target);
    }
  }

  async function runAction(target: string): Promise<void> {
    if (target === "refresh") {
      agentsFailed = false;
      loadingAgents = true;
      render();
      remote();
      return;
    }
    try {
      await clicked(
        config,
        dispatch,
        target,
        (permission) => {
          if (platform() === "darwin") {
            privacyWatcher.watch(permission);
          }
        },
        surfaceNotice
      );
    } finally {
      if (refreshesLocal(target)) {
        await readLocal();
      } else if (refreshesRemote(target)) {
        remote();
      }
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
    remote,
    extensions(pending) {
      // A notice carries only pending requests; update them now.
      extensions = pending;
      render();
    },
    open() {
      windowOpen = true;
      if (Date.now() - remoteAt > 60_000) {
        remote();
      }
      void readLocal();
      send({ type: "open" });
    },
  };
  return handle;
}

function refreshesLocal(target: string): boolean {
  return (
    target.startsWith("mcp:") ||
    target.startsWith("browser:") ||
    target.startsWith("privacy:")
  );
}

function refreshesRemote(target: string): boolean {
  return (
    target === "reconnect" ||
    target === "setup" ||
    target === "sharing-change" ||
    target === "sharing-stop" ||
    target.startsWith("permission:") ||
    target.startsWith("extend:") ||
    target.startsWith("remove:") ||
    target.startsWith("notify-agents:")
  );
}

function stateLabel(state: UiStatus["state"]): string {
  return {
    connected: "Online",
    connecting: "Connecting…",
    offline: "Reconnecting…",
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
      title: "Hither is reconnecting",
      detail:
        "Your machine is temporarily offline. Changes sync once back online.",
      actions: [{ id: "reconnect", label: "Reconnect now" }],
    });
  }
  if (staged) {
    items.push({
      id: "update",
      title: "Update ready",
      detail: "Restart Hither to finish installing the latest version.",
      actions: [{ id: "update-restart", label: "Restart to update" }],
    });
  } else if (state === "update_required") {
    items.push({
      id: "update",
      title: "Update required",
      detail: "Install the latest Hither helper to reconnect.",
      actions: [{ id: "update-check", label: "Check for updates" }],
    });
  }
  return items;
}

function extensionItem(connection: ExtensionConnection): Item {
  return {
    id: `extend-${connection.connectionId}`,
    title: extensionText(connection),
    detail: "Choose whether this AI app should keep access without expiring.",
    actions: [
      {
        id: `extend:allow:${connection.connectionId}`,
        label: "Allow always",
      },
      ...(connection.requestedAt === null
        ? []
        : [{ id: `extend:deny:${connection.connectionId}`, label: "Decline" }]),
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
      title:
        row.state === "unknown"
          ? `Couldn’t check ${row.title}`
          : `${row.title} is off`,
      detail:
        row.state === "unknown"
          ? "Open System Settings to verify Hither is enabled."
          : "Enable this in System Settings so AI apps can use it when allowed.",
      actions: [{ id: `privacy:${row.permission}`, label: "Open settings" }],
    }));
}

const mcpDetail: Record<LocalOutput<"mcp.list">[number]["state"], string> = {
  ready: "",
  off: "Off",
  disabled_in_source: "Turned off in its app",
  needs_selection: "Needs approval",
  reconfirm: "Sign-in changed · allow again",
  missing_command: "Command not found",
  unsupported: "Not supported yet",
  malformed: "Check settings in its app",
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
    detail: mcpDetail[row.state],
    actions,
  };
}

function agentItem(connection: Connection): Item {
  return {
    id: connection.grantId,
    title: consentLabel(connection.agentName),
    icon: agentIcon(connection.agentName),
    summary: capabilitySummary(connection.permissions),
    detail: accessSummary(connection),
    ...(connection.mcpServers
      ? { toolIds: connection.mcpServers.map((id) => `mcp-${id}`) }
      : {}),
    actions: agentActions(connection),
  };
}

function capabilitySummary(p: Connection["permissions"]): string {
  const active: string[] = [];
  if (p.read !== "off" || p.write !== "off") {
    active.push("Files");
  }
  if (p.terminal !== "off") {
    active.push("Terminal");
  }
  if (p.browser) {
    active.push("Browser");
  }
  if (p.mcp) {
    active.push("Tools");
  }
  if (p.desktop) {
    active.push("Screen");
  }
  return active.length > 0 ? active.join(" · ") : "No access enabled";
}

/** Running Terminal sessions are local facts: shown with no network read. */
function commandItems(connections: Connection[]): Item[] {
  return listLocalSessions()
    .filter((session) => session.running)
    .map((session) => ({
      id: session.id,
      title: commandLabel(session.command),
      detail: `Started by ${consentLabel(
        connections.find((c) => c.grantId === session.authority)?.agentName ??
          "AI app"
      )}`,
      actions: [{ id: `kill:${session.id}`, label: "Stop command" }],
    }));
}

function settingsActions(
  version: string | null,
  notifyAgents: boolean | undefined,
  account: LocalOutput<"connections.list">["account"]
): Action[] {
  const actions: Action[] = [];
  if (notifyAgents !== undefined) {
    actions.push({
      id: `notify-agents:${notifyAgents ? "off" : "on"}`,
      label: "Notify AI apps",
      detail: "Let connected apps know when this machine comes online",
      checked: notifyAgents,
    });
  }
  // What the managing account may give other agents; asked here, item by item.
  if (account) {
    actions.push({
      id: "sharing-change",
      label: "Manage remote sharing",
      detail: `Control what ${displayLabel(account.email, 40)} can share with AI apps`,
    });
    if (account.sharing) {
      actions.push({
        id: "sharing-stop",
        label: "Stop remote approvals",
        detail: "Require local approval on this machine for every new app",
      });
    }
  }
  if (version !== null) {
    actions.push({
      id: "update-check",
      label: "Check for updates",
      detail: `Version ${version}`,
    });
  }
  actions.push(
    {
      id: "dashboard",
      label: "Open web dashboard",
      detail: "Manage folders, activity, and account settings",
    },
    {
      id: "connect",
      label: "Setup guide",
      detail: "See how to connect Claude, ChatGPT, Cursor, and more",
    }
  );
  return actions;
}

function accessSummary(connection: Connection): string {
  const details: string[] = [];
  if (connection.expiresAt === null) {
    details.push("Lasting access");
  } else {
    details.push(`Expires ${formatExpiry(connection.expiresAt)}`);
  }
  if (connection.grantedBy) {
    details.push(`Shared by ${consentLabel(connection.grantedBy)}`);
  }
  return details.join(" · ");
}

function formatExpiry(timestamp: number): string {
  const date = new Date(timestamp);
  const diffMs = timestamp - Date.now();
  if (diffMs > 0 && diffMs < 60 * 60_000) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return `in ${mins} min`;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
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
  const copy = permissionCopy(p);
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
      label: copy[row].label,
      detail: copy[row].detail,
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
    {
      id: `access:${connection.grantId}`,
      label: "Folder rules",
      detail: "Choose allowed and blocked folders on the web dashboard",
    },
    { id: `remove:${connection.grantId}`, label: "Remove access" },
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
    title: consentLabel(summary?.title ?? "AI browser"),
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

type Click = (id: string) => Promise<unknown>;
type SurfaceNotice = (tone: Notice["tone"], text: string) => Promise<void>;

/** Each tray or window action id maps to one local operation. */
function clickHandlers(
  config: Config,
  dispatch: LocalDispatch,
  onWatchPrivacy: (permission: z.infer<typeof privacyPermissionSchema>) => void,
  onNotice: SurfaceNotice
): [string, Click][] {
  const open = (path: string) => async () => {
    openUrl(`${config.url}${path}`);
  };
  return [
    ["reconnect", async () => await dispatch("connection.reconnect", {})],
    [
      "update-check",
      async () => await updateClicked(dispatch, false, onNotice),
    ],
    [
      "update-restart",
      async () => await updateClicked(dispatch, true, onNotice),
    ],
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
        await dispatch("connections.revoke", { grantId: id.slice(7) }),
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
  onWatchPrivacy: (permission: z.infer<typeof privacyPermissionSchema>) => void,
  onNotice: SurfaceNotice
): Promise<void> {
  const handler = clickHandlers(
    config,
    dispatch,
    onWatchPrivacy,
    onNotice
  ).find(([key]) => (key.endsWith(":") ? id.startsWith(key) : id === key));
  if (!handler) {
    throw new Error("ui_action_unknown");
  }
  await handler[1](id);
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
  restart: boolean,
  onNotice: SurfaceNotice
): Promise<void> {
  if (restart) {
    await dispatch("update.restart", {});
    return;
  }
  const result = await dispatch("update.check", {});
  const notices: Record<typeof result, { tone: Notice["tone"]; text: string }> =
    {
      current: { tone: "success", text: "You’re up to date." },
      ready: {
        tone: "info",
        text: "Update ready. Restart Hither to install.",
      },
      busy: {
        tone: "info",
        text: "Hither is busy right now. It will update once active tasks finish.",
      },
      scheduled: {
        tone: "info",
        text: "Update check scheduled. Try again in a moment.",
      },
    };
  const notice = notices[result];
  await onNotice(notice.tone, notice.text);
}

function permissionCopy(p: Connection["permissions"]) {
  return {
    files: {
      label: "Files",
      detail:
        p.read !== "off" && p.write === "off"
          ? "Read files on this machine"
          : "Read and edit files on this machine",
    },
    terminal: {
      label: "Terminal",
      detail:
        p.terminal === "full" || platform() === "win32"
          ? "Run any command as your user"
          : "Run commands inside the safety sandbox",
    },
    browser: {
      label: "Browser",
      detail: "Browse the web with the AI browser",
    },
    mcp: {
      label: "Tools",
      detail: "Use enabled app tools with their saved sign-ins",
    },
    desktop: {
      label: "Screen control",
      detail: "View your screen and operate apps",
    },
  };
}
