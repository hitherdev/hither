import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import { extensionList, extensionPrompt } from "../shared/extensions";
import type { ExtensionConnection } from "../shared/extensions";
import { api } from "./api";
import { ask, dialogAvailable } from "./consent-dialog";
import type { Answer } from "./consent-dialog";
import { withInteraction } from "./local-interaction";
import { stateDir } from "./state";
import type { Config } from "./state";

export async function listExtensions(
  config: Config
): Promise<ExtensionConnection[]> {
  return extensionList.parse(
    await api("/api/device/extensions", config.token, {}, config.url)
  ).connections;
}
export async function decideExtension(
  config: Config,
  connection: ExtensionConnection,
  decision: "allow" | "deny"
): Promise<void> {
  await api(
    "/api/device/extensions/decide",
    config.token,
    {
      connectionId: connection.connectionId,
      decision,
      ...(connection.requestedAt === null
        ? {}
        : { requestedAt: connection.requestedAt }),
    },
    config.url
  );
}
const seenSchema = z.record(z.string(), z.number());
export function extensionNotifications(
  config: Config,
  show: (connections: ExtensionConnection[]) => void
) {
  let queue = Promise.resolve();
  return async (connections: ExtensionConnection[]): Promise<void> => {
    show(connections);
    const next = queue.then(
      async () => await notifyNewRequests(config, connections)
    );
    queue = next.catch((error: unknown) =>
      console.error("extension_notification_failed", error)
    );
    await next;
  };
}
async function readSeen(): Promise<Record<string, number>> {
  try {
    return seenSchema.parse(
      JSON.parse(
        await readFile(join(stateDir, "extension-notices.json"), "utf-8")
      ) as unknown
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
}
async function notifyNewRequests(
  config: Config,
  connections: ExtensionConnection[]
): Promise<void> {
  const seen = await readSeen();
  for (const connection of connections) {
    if (
      connection.requestedAt === null ||
      seen[connection.connectionId] === connection.requestedAt
    ) {
      continue;
    }
    // Seen only once the person had the prompt, so a busy lock or a crash
    // before it showed leaves the request for the next notice.
    const answer = await offerExtension(connection);
    if (answer === "busy") {
      continue;
    }
    seen[connection.connectionId] = connection.requestedAt;
    await writeSeen(seen);
    if (answer !== null) {
      await decideExtension(config, connection, answer ? "allow" : "deny");
    }
  }
}

/** The request as consent text, with requester labels made visible. */
export function extensionText(connection: ExtensionConnection): string {
  return extensionPrompt({
    ...connection,
    agentName: consentLabel(connection.agentName),
    accountName: consentLabel(connection.accountName),
  });
}

/** "busy" when another process holds the interaction lock. */
async function offerExtension(
  connection: ExtensionConnection
): Promise<Answer | "busy"> {
  if (process.env.HITHER_NO_TRAY || !dialogAvailable()) {
    return null;
  }
  try {
    return await withInteraction(
      async () => await ask(extensionText(connection))
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return "busy";
    }
    throw error;
  }
}

async function writeSeen(seen: Record<string, number>): Promise<void> {
  const recent = Object.fromEntries(
    Object.entries(seen)
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 100)
  );
  const path = join(stateDir, "extension-notices.json");
  await writeFile(`${path}.tmp`, JSON.stringify(recent), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}
