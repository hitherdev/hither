import { consentLabel } from "../shared/consent-label";
import { callHandle } from "../shared/handle";
import { api } from "./api";
import { confirm } from "./confirm";
import { extensionText } from "./extensions";
import { HelperStoppedError, contactHelper } from "./local-control";
import { withInteraction } from "./local-interaction";
import { localOperations } from "./local-protocol";
import { machineStatus, revokeMachine } from "./local-state";
import { readConfig } from "./state";

export async function localCommand(args: string[]): Promise<void> {
  const [command, action, value, profile] = args;
  if (command === "status") {
    await statusCommand();
    return;
  }
  if (command === "revoke") {
    await revokeMachine(await readConfig());
    console.log(
      "Device access revoked. The service will wait for a new pairing."
    );
    return;
  }
  if (command === "notifications") {
    await notificationsCommand(action);
    return;
  }
  if (command === "sessions") {
    await sessionsCommand(action, value);
    return;
  }
  if (command === "extend") {
    await extendCommand(action);
    return;
  }
  await browserCommand(action, value, profile);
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
async function browserCommand(
  action?: string,
  value?: string,
  profile?: string
): Promise<void> {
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
