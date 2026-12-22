import { platform } from "node:os";

import type { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import { api } from "./api";
import { enterSetup } from "./app";
import { forgetGrant, recordLasting } from "./approvals";
import {
  agentBrowserStatus,
  changeBrowserCopy,
  openAgentBrowser,
  returnAgentBrowser,
  stopImportedBrowser,
} from "./browser/browser";
import {
  importBrowserSession,
  listImportedProfiles,
  removeImportedProfile,
} from "./browser/profiles";
import { browserSources, discoverProfiles } from "./browser/sources";
import { browserMenu, browserClicked, chooseProfile } from "./browser/tray";
import { ask } from "./consent-dialog";
import { acceptDeepLink } from "./deep-link";
import { decideExtension, extensionText, listExtensions } from "./extensions";
import { withInteraction } from "./local-interaction";
import { changeLocalPermissions, withRow } from "./local-permissions";
import { localOperations } from "./local-protocol";
import type {
  LocalDispatch,
  LocalInput,
  LocalOperation,
  LocalOutput,
} from "./local-protocol";
import { machineStatus, revokeMachine } from "./local-state";
import {
  companyEndpointText,
  forgetServer,
  inventory,
  setServerEnabled,
} from "./mcp";
import { releaseDesktop } from "./plugins/desktop";
import { resumeDesktop, stopDesktop } from "./plugins/desktop-control";
import { privacyStatus, observePrivacy, recordPrivacyFailure } from "./privacy";
import { askSharing, saveSharing, sharingStatus, stopSharing } from "./sharing";
import { stopHelper } from "./shutdown";
import type { Config } from "./state";
import {
  killSession,
  listLocalSessions,
  revokeSessions,
} from "./terminal/sessions";
import { openUi } from "./ui";
import { checkForUpdate, restartToUpdate } from "./update";

type Handlers = {
  [K in LocalOperation]: (input: LocalInput<K>) => Promise<LocalOutput<K>>;
};

export function localControl(
  config: () => Promise<Config>,
  state: () => LocalOutput<"status">["state"],
  reconnect?: () => boolean
): LocalDispatch {
  const call = async (path: string, input: unknown) => {
    const current = await config();
    return await api(path, current.token, input, current.url);
  };
  const handlers: Handlers = {
    "privacy.status": async () => await privacyStatus(),
    "helper.quit": async () => {
      revokeSessions();
      await releaseDesktop();
      setImmediate(() => stopHelper(0));
      return { accepted: true };
    },
    "sessions.list": async () => ({
      pid: process.pid,
      sessions: listLocalSessions(),
    }),
    "sessions.kill": async ({ sessionId }) => ({
      accepted: killSession(sessionId),
    }),
    "connections.list": async () =>
      localOperations["connections.list"].output.parse(
        await call("/api/device/connections", {})
      ),
    "connections.permissions": async (input) =>
      await changeLocalPermissions(
        await config(),
        input.grantId,
        "permissions" in input
          ? () => input.permissions
          : (current) => withRow(current, input.row, input.enabled)
      ),
    "connections.revoke": async ({ grantId, confirmed }) => {
      if (confirmed !== true) {
        const current = await config();
        const connection = (
          await handlers["connections.list"]({})
        ).connections.find((c) => c.grantId === grantId);
        if (!connection) {
          throw new Error("connection_inactive");
        }
        const allowed = await withInteraction(
          async () =>
            (await ask(
              `Remove ${consentLabel(connection.agentName)} from ${consentLabel(current.name)}? It will lose access to this machine.`
            )) === true
        );
        if (!allowed) {
          return { accepted: false };
        }
      }
      await call("/api/device/connections/revoke", { grantId });
      await forgetGrant(grantId);
      revokeSessions(grantId);
      await releaseDesktop(grantId);
      return { accepted: true };
    },
    "device.revoke": async () => {
      await revokeMachine(await config());
      return { accepted: true };
    },
    "sharing.status": async () => await sharingStatus(await config()),
    "sharing.change": async () => {
      const current = await config();
      const { account } = await handlers["connections.list"]({});
      if (!account) {
        throw new Error("machine_not_enrolled");
      }
      const choice = await withInteraction(
        async () => await askSharing(account.email, current.name, true)
      );
      await saveSharing(current, account.id, choice);
      return { accepted: true };
    },
    "sharing.stop": async () => ({
      accepted: await stopSharing(await config()),
    }),
    "device.settings": async (input) =>
      localOperations["device.settings"].output.parse(
        await call("/api/device/settings", input)
      ),
    status: async () => await machineStatus(state(), config),
    "setup.connect": async ({ link }) => ({
      accepted: link ? await acceptDeepLink(link) : await enterSetup(),
    }),
    "extensions.list": async () => ({
      connections: await listExtensions(await config()),
    }),
    "extensions.decide": async ({ connectionId, decision }) => {
      const current = await config();
      const connection = (await listExtensions(current)).find(
        (c) => c.connectionId === connectionId
      );
      if (!connection) {
        throw new Error("extension_unavailable");
      }
      const allowed = decision
        ? decision === "allow"
        : await withInteraction(
            async () =>
              (await ask(
                `${extensionText(connection)}\n\nAllow lasting access?`
              )) === true
          );
      const chosen = decision === "deny" || !allowed ? "deny" : "allow";
      if (chosen === "allow" || connection.requestedAt !== null) {
        await decideExtension(current, connection, chosen);
      }
      if (chosen === "allow") {
        await recordLasting(connectionId);
      }
      return { accepted: chosen === "allow" };
    },
    "browser.menu": async () => await browserMenu(),
    "browser.click": async ({ id }) => ({
      accepted: await observePrivacy(
        async () => await browserClicked(id, recordPrivacyFailure)
      ),
    }),
    "browser.control": async ({ action }) => {
      await (action === "return"
        ? Promise.resolve(returnAgentBrowser())
        : openAgentBrowser(action === "takeover"));
      return { accepted: true };
    },
    "browser.use": async ({ profile }) => {
      await chooseProfile(profile);
      return { accepted: true };
    },
    "browser.status": async () => await agentBrowserStatus(),
    "browser.list": async () =>
      await Promise.all(
        browserSources.map(async (source) => ({
          browser: source.id,
          name: source.name,
          profiles: (await discoverProfiles(source)).map(({ id, name }) => ({
            id,
            name,
          })),
          ...(platform() === "win32" && source.engine === "chromium"
            ? { note: "App-bound encrypted profiles cannot be imported." }
            : {}),
        }))
      ),
    "browser.profiles": async () => await listImportedProfiles(),
    "browser.import": async ({ source, profile, confirmed }) =>
      await observePrivacy(
        async () =>
          await withInteraction(
            async () =>
              await importBrowserSession(source, profile, {
                approve: async (text) =>
                  confirmed === true || (await ask(text)) === true,
              })
          )
      ),
    "browser.remove": async ({ profile, confirmed }) => {
      await withInteraction(async () => {
        if (
          !confirmed &&
          (await ask(
            "Delete this agent browser profile and its copied sessions? This does not sign out the source browser."
          )) !== true
        ) {
          throw new Error("browser_removal_denied");
        }
        await changeBrowserCopy(async () => {
          await stopImportedBrowser(profile);
          await removeImportedProfile(profile, async () => true);
        });
      });
      return { accepted: true };
    },
    "mcp.list": async () => await inventory(),
    "mcp.set": async ({ server, enabled, confirmed }) => {
      const row = (await inventory()).find((item) => item.id === server);
      if (!row) {
        throw new Error("mcp_server_not_found");
      }
      // A company endpoint sends tool data off this machine: ask at the machine.
      if (enabled && row.endpoint && confirmed !== true) {
        const allowed = await withInteraction(
          async () => (await ask(companyEndpointText(row))) === true
        );
        if (!allowed) {
          return { accepted: false };
        }
      }
      await setServerEnabled(server, enabled);
      return { accepted: true };
    },
    "mcp.forget": async ({ server }) => {
      await forgetServer(server);
      return { accepted: true };
    },
    "update.check": async () => await checkForUpdate(),
    "update.restart": async () => {
      await restartToUpdate();
      return { accepted: true };
    },
    "ui.open": async () => ({ accepted: openUi() }),
    "desktop.stop": async () => {
      await stopDesktop();
      return { accepted: true };
    },
    "desktop.resume": async () => {
      resumeDesktop();
      return { accepted: true };
    },
    "connection.reconnect": async () => ({
      accepted: reconnect ? reconnect() : false,
    }),
  };
  return async <K extends LocalOperation>(
    operation: K,
    input: LocalInput<K>
  ): Promise<LocalOutput<K>> => {
    if (!Object.hasOwn(localOperations, operation)) {
      throw new Error("unknown_local_operation");
    }
    // The protocol boundary correlates the operation name with its parsed input and output.
    const handler = handlers[operation] as (
      value: z.infer<(typeof localOperations)[K]["input"]>
    ) => Promise<LocalOutput<K>>;
    const parsed = localOperations[operation].input.parse(
      input
    ) as LocalInput<K>;
    return await handler(parsed);
  };
}
