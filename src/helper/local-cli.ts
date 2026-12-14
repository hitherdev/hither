import { consentLabel } from "../shared/consent-label";
import { callHandle } from "../shared/handle";
import { api } from "./api";
import { confirm } from "./confirm";
import { extensionText } from "./extensions";
import { HelperStoppedError, contactHelper } from "./local-control";
import { withInteraction } from "./local-interaction";
import { localOperations } from "./local-protocol";
import { machineStatus, revokeMachine } from "./local-state";
import { companyEndpointText } from "./mcp";
import {
  askSharing,
  describeSharing,
  saveSharing,
  sharingStatus,
  stopSharing,
} from "./sharing";
import { readConfig } from "./state";
import type { Config } from "./state";

const updateNotices = {
  current: "Hither is up to date.",
  ready:
    "An update is ready. It installs when Hither is idle, or choose Restart to update in the Hither window.",
  busy: "Hither is busy. It will update when calls and Terminal sessions finish.",
  scheduled: "The next update check is scheduled. Try again later.",
};

const localCommands: Record<
  string,
  (action?: string, value?: string) => Promise<void>
> = {
  status: async () => await statusCommand(),
  revoke: async () => {
    await revokeMachine(await readConfig());
    console.log(
      "Device access revoked. The service will wait for a new pairing."
    );
  },
  notifications: async (action) => await notificationsCommand(action),
  sessions: async (action, value) => await sessionsCommand(action, value),
  open: async () => {
    const { accepted } = await contactHelper("ui.open", {});
    if (!accepted) {
      throw new Error("ui_unavailable");
    }
  },
  update: async () => {
    console.log(updateNotices[await contactHelper("update.check", {})]);
  },
  desktop: async (action) => await desktopCommand(action),
  extend: async (action) => await extendCommand(action),
  mcp: async (action, value) => await mcpCommand(action, value),
  sharing: async (action) => await sharingCommand(action),
};

/**
 * What this machine's account may give other agents from its Connect screen.
 * Runs in this terminal, not through the running helper, so each answer is
 * typed here at the machine.
 */
async function sharingCommand(action = "show"): Promise<void> {
  const actions: Record<string, (config: Config) => Promise<void>> = {
    show: showSharing,
    change: changeSharing,
    stop: async (config) => {
      console.log(
        (await stopSharing(config))
          ? "Remote approvals stopped. Agents the account connected from its Connect screen lost access; agents approved here keep theirs."
          : "Remote approvals were already off."
      );
    },
  };
  if (!Object.hasOwn(actions, action)) {
    throw new Error("Usage: hither sharing [show | change | stop]");
  }
  await actions[action]!(await readConfig());
}
async function changeSharing(config: Config): Promise<void> {
  const { account } = localOperations["connections.list"].output.parse(
    await api("/api/device/connections", config.token, {}, config.url)
  );
  if (!account) {
    throw new Error(
      "No account manages this machine. Run hither enroll with a code from the dashboard first."
    );
  }
  const choice = await withInteraction(
    async () => await askSharing(account.email, config.name, false)
  );
  await saveSharing(config, account.id, choice);
  console.log(describeSharing(choice));
}
async function showSharing(config: Config): Promise<void> {
  const status = await sharingStatus(config);
  console.log(
    status.account
      ? `Managed by ${consentLabel(status.account.email)}.`
      : "No account manages this machine, or the service cannot be reached."
  );
  console.log(
    describeSharing({
      permissions: status.sharing?.permissions ?? null,
      mcpServers: status.sharing?.mcpServers ?? [],
    })
  );
  if (status.changed.length > 0) {
    console.log(
      `Changed since shared, so paused for agents the account connected: ${status.changed.map(consentLabel).join(", ")}. Run hither sharing change to share them again.`
    );
  }
  if (status.sharing && !status.synced) {
    console.log(
      "The service has not confirmed this limit yet, so agents the account connected remotely are paused. Run hither sharing change to send it again."
    );
  }
}

export async function localCommand(args: string[]): Promise<void> {
  const [command, action, value, profile] = args;
  const handler =
    command && Object.hasOwn(localCommands, command)
      ? localCommands[command]
      : undefined;
  if (handler) {
    await handler(action, value);
    return;
  }
  await browserCommand(action, value, profile);
}

async function desktopCommand(action?: string): Promise<void> {
  if (action === "stop") {
    await contactHelper("desktop.stop", {});
    console.log(
      "Desktop control stopped. Run hither desktop resume to allow it again."
    );
    return;
  }
  if (action === "resume") {
    await contactHelper("desktop.resume", {});
    console.log("Agents can control the desktop again.");
    return;
  }
  const { desktop } = await contactHelper("status", {});
  console.log(
    desktop.paused
      ? "Desktop control is stopped. Run hither desktop resume to allow it."
      : desktop.controller
        ? `${consentLabel(desktop.controller)} is controlling the desktop.`
        : "No agent is controlling the desktop."
  );
}

const mcpStates = {
  ready: "available to agents with MCP access",
  off: "off in Hither",
  disabled_in_source: "switched off in its app",
  needs_selection: "company endpoint: run hither mcp on ID to allow it",
  reconfirm: "its sign-in changed: run hither mcp on ID to allow it again",
  missing_command: "its command is not installed",
  unsupported: "uses a transport Hither does not support",
  malformed: "its configuration cannot be read",
  project_scoped: "set up for one project only",
};

async function mcpCommand(action?: string, server?: string): Promise<void> {
  if (!action || action === "list") {
    for (const row of await contactHelper("mcp.list", {})) {
      const from = row.sources.join(", ");
      console.log(
        `${row.id}  ${consentLabel(row.name)} · ${from} · ${mcpStates[row.state].replace("ID", row.id)}`
      );
    }
    return;
  }
  if (!server || !["on", "off", "forget"].includes(action)) {
    throw new Error("Usage: hither mcp [list | on ID | off ID | forget ID]");
  }
  if (action === "forget") {
    await contactHelper("mcp.forget", { server });
    console.log("Hither's choices for that server are cleared.");
    return;
  }
  await switchServer(server, action === "on");
}

async function switchServer(server: string, enabled: boolean): Promise<void> {
  const row = (await contactHelper("mcp.list", {})).find(
    (item) => item.id === server
  );
  if (!row) {
    throw new Error("No server has that ID. Run hither mcp list to check.");
  }
  const confirmed =
    !enabled ||
    !row.endpoint ||
    (await withInteraction(
      async () => await confirm(companyEndpointText(row))
    ));
  if (!confirmed) {
    throw new Error("Not allowed.");
  }
  await contactHelper("mcp.set", { server, enabled, confirmed: true });
  console.log(
    enabled
      ? "Agents with MCP access can use it."
      : "Off. Agents cannot list or call it until you turn it on."
  );
}

async function extendCommand(action?: string): Promise<void> {
  if (!action || action === "list") {
    console.log(
      JSON.stringify(await contactHelper("extensions.list", {}), null, 2)
    );
    return;
  }
  const { connections } = await contactHelper("extensions.list", {});
  const connection = connections.find((c) => c.connectionId === action);
  if (!connection) {
    throw new Error("extension_unavailable");
  }
  const allowed = await withInteraction(async () => {
    console.log(extensionText(connection));
    return await confirm("Allow lasting access?");
  });
  const result = await contactHelper("extensions.decide", {
    connectionId: action,
    decision: allowed ? "allow" : "deny",
  });
  console.log(
    result.accepted
      ? "Access lasts until you remove it."
      : "Access was not extended."
  );
}
async function sessionsCommand(action?: string, value?: string): Promise<void> {
  if (action !== "kill") {
    console.log(JSON.stringify(await contactHelper("sessions.list", {})));
    return;
  }
  const id = callHandle.safeParse(value);
  if (!id.success) {
    throw new Error("Invalid session ID. Run hither sessions list to find it.");
  }
  const result = await contactHelper("sessions.kill", { sessionId: id.data });
  if (!result.accepted) {
    throw new Error(
      "No running session has that ID. Run hither sessions list to check."
    );
  }
  console.log("Kill requested. Run hither sessions list to check the result.");
}
async function printBrowserStatus(): Promise<void> {
  const status = await contactHelper("browser.status", {});
  console.log(
    status.missing
      ? "Agents use: a browser copy that is missing. Run hither browser use blank or import a copy again."
      : `Agents use: ${status.selected ? `copy of ${consentLabel(status.selected.name)} (${status.selected.id})` : "a blank browser"}`
  );
  if (status.otherProfileHeld) {
    console.log(
      "Another browser profile is paused. Run hither browser return to release it."
    );
  }
  if (status.heldByPerson) {
    console.log(
      "You have the agent browser. Run hither browser return when you finish."
    );
  } else if (status.controller) {
    console.log(`${consentLabel(status.controller)} is using it.`);
  }
  console.log(status.running ? "Running." : "Not running.");
}

/** What agents use and who holds it, and the person's open, take over and return. */
async function browserControlCommand(
  action?: string,
  value?: string
): Promise<boolean> {
  if (action === "status") {
    await printBrowserStatus();
    return true;
  }
  if (action === "open" || action === "takeover" || action === "return") {
    await contactHelper("browser.control", { action });
    console.log(
      {
        open: "Agent browser opened.",
        takeover:
          "You have the agent browser; agents wait. Run hither browser return when you finish.",
        return: "Control returned. Agents take a fresh snapshot before acting.",
      }[action]
    );
    return true;
  }
  if (action === "use" && value) {
    await contactHelper("browser.use", { profile: value });
    console.log(
      value === "blank"
        ? "Agents now use a blank browser."
        : "Agents now use this copy when they name no profile."
    );
    return true;
  }
  return false;
}

async function browserCommand(
  action?: string,
  value?: string,
  profile?: string
): Promise<void> {
  if (await browserControlCommand(action, value)) {
    return;
  }
  if (action === "import" && value) {
    const approved = await withInteraction(
      async () =>
        await confirm(
          `Copy cookies, history and bookmarks from ${consentLabel(value)}${profile ? ` / ${consentLabel(profile)}` : ""} into a separate agent browser profile? Agents can act with these sign-ins. Passwords, tabs and local storage are not copied. Close the source browser first.`
        )
    );
    if (!approved) {
      throw new Error("browser_import_denied");
    }
    console.log(
      JSON.stringify(
        await contactHelper("browser.import", {
          source: value,
          profile,
          confirmed: true,
        }),
        null,
        2
      )
    );
    return;
  }
  if (action === "profiles") {
    console.log(
      JSON.stringify(await contactHelper("browser.profiles", {}), null, 2)
    );
    return;
  }
  if (action === "remove" && value) {
    const approved = await withInteraction(
      async () =>
        await confirm(
          "Delete this agent browser profile and its copied sessions? This does not sign out the source browser."
        )
    );
    if (!approved) {
      throw new Error("browser_removal_denied");
    }
    await contactHelper("browser.remove", { profile: value, confirmed: true });
    console.log("Agent browser profile removed.");
    return;
  }
  for (const browser of await contactHelper("browser.list", {})) {
    console.log(JSON.stringify(browser));
  }
}

async function statusCommand(): Promise<void> {
  let result;
  try {
    result = await contactHelper("status", {});
  } catch (error) {
    if (!(error instanceof HelperStoppedError)) {
      throw error;
    }
    result = await machineStatus("stopped");
  }
  console.log(JSON.stringify(result, null, 2));
}

async function notificationsCommand(action?: string): Promise<void> {
  if (action !== undefined && action !== "on" && action !== "off") {
    throw new Error("Usage: hither notifications [on|off]");
  }
  const input = action === undefined ? {} : { notifyAgents: action === "on" };
  let result: { notifyAgents: boolean };
  try {
    result = await contactHelper("device.settings", input);
  } catch (error) {
    if (!(error instanceof HelperStoppedError)) {
      throw error;
    }
    const current = await readConfig();
    result = localOperations["device.settings"].output.parse(
      await api("/api/device/settings", current.token, input, current.url)
    );
  }
  console.log(JSON.stringify(result, null, 2));
}
