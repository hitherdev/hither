import { platform } from "node:os";

import type { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import { api } from "./api";
import { changeBrowserCopy, stopImportedBrowser } from "./browser/browser";
import {
  importBrowserSession,
  listImportedProfiles,
  removeImportedProfile,
} from "./browser/profiles";
import { browserSources, discoverProfiles } from "./browser/sources";
import { browserMenu, browserClicked } from "./browser/tray";
import { ask } from "./consent-dialog";
import { acceptDeepLink } from "./deep-link";
import { decideExtension, extensionText, listExtensions } from "./extensions";
import { withInteraction } from "./local-interaction";
import { changeLocalPermissions } from "./local-permissions";
import { localOperations } from "./local-protocol";
import type {
  LocalDispatch,
  LocalInput,
  LocalOperation,
  LocalOutput,
} from "./local-protocol";
import { machineStatus, revokeMachine } from "./local-state";
import { macSetup } from "./mac-app";
import { checkMacUpdate, restartToUpdate } from "./mac-update";
import { releaseDesktop } from "./plugins/desktop";
import { privacyStatus, observePrivacy, recordPrivacyFailure } from "./privacy";
import { stopHelper } from "./shutdown";
import type { Config } from "./state";
import {
  killSession,
  listLocalSessions,
  revokeSessions,
} from "./terminal/sessions";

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
    "connections.permissions": async ({ grantId, permissions }) =>
      await changeLocalPermissions(await config(), grantId, permissions),
    "connections.revoke": async ({ grantId }) => {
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
      await call("/api/device/connections/revoke", { grantId });
      revokeSessions(grantId);
      await releaseDesktop(grantId);
      return { accepted: true };
    },
    "device.revoke": async () => {
      await revokeMachine(await config());
      return { accepted: true };
    },
    "device.settings": async (input) =>
      localOperations["device.settings"].output.parse(
        await call("/api/device/settings", input)
      ),
    status: async () => await machineStatus(state(), config),
    "setup.connect": async ({ link }) => ({
      accepted: link ? await acceptDeepLink(link) : await macSetup(),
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
      return { accepted: chosen === "allow" };
    },
    "browser.menu": async () => await browserMenu(),
    "browser.click": async ({ id }) => ({
      accepted: await observePrivacy(
        async () => await browserClicked(id, recordPrivacyFailure)
      ),
    }),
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
    "update.check": async () => await checkMacUpdate(),
    "update.restart": async () => {
      await restartToUpdate();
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
