import type { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import { narrowPermissions } from "../shared/permissions";
import type { FolderRules, Permissions } from "../shared/permissions";
import { api } from "./api";
import { recordGrant } from "./approvals";
import { ask } from "./consent-dialog";
import { withInteraction } from "./local-interaction";
import { localOperations } from "./local-protocol";
import type { permissionRow } from "./local-protocol";
import { terminalQuestion, separatePermissionQuestion } from "./prompt";
import type { Config } from "./state";

const grantLocks = new Map<string, Promise<void>>();

export async function changeLocalPermissions(
  config: Config,
  grantId: string,
  change: (current: Permissions) => Permissions
) {
  const previous = grantLocks.get(grantId);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  grantLocks.set(grantId, gate);
  if (previous) {
    await previous;
  }
  try {
    return await applyLocalPermissions(config, grantId, change);
  } finally {
    release();
    if (grantLocks.get(grantId) === gate) {
      grantLocks.delete(grantId);
    }
  }
}

async function applyLocalPermissions(
  config: Config,
  grantId: string,
  change: (current: Permissions) => Permissions
) {
  const { connections } = localOperations["connections.list"].output.parse(
    await api("/api/device/connections", config.token, {}, config.url)
  );
  const connection = connections.find((c) => c.grantId === grantId);
  if (!connection) {
    throw new Error("connection_inactive");
  }
  const chosen = { ...change(connection.permissions) };
  if (
    process.platform === "win32" &&
    connection.permissions.terminal === "off" &&
    chosen.terminal !== "off"
  ) {
    chosen.terminal = "full";
  }
  const questions = permissionQuestions(connection.permissions, chosen);
  if (
    connection.expiresAt !== null &&
    (chosen.terminal === "full" || chosen.desktop || chosen.mcp)
  ) {
    throw new Error("lasting_connection_required");
  }
  if (questions.length) {
    await withInteraction(async () => {
      for (const question of questions) {
        const context = `${consentLabel(connection.agentName)} (unverified) on ${consentLabel(config.name)}; until you revoke it.${folderFacts(connection.folders)}`;
        if ((await ask(`${context}\n\n${question}`)) !== true) {
          throw new Error("local_approval_denied");
        }
      }
    });
  }
  const saved = localOperations["connections.permissions"].output.parse(
    await api(
      "/api/device/connections/permissions",
      config.token,
      {
        grantId,
        permissions: chosen,
        expectedPermissions: connection.permissions,
      },
      config.url
    )
  );
  // Approved here, so it is now this machine's own grant, whoever made it.
  await recordGrant(grantId, {
    agentName: connection.agentName,
    permissions: narrowPermissions(chosen, saved.permissions),
    expiresAt: connection.expiresAt,
    mcpServers: connection.mcpServers,
    // The folder rules in force as listed here, which the Worker also keeps.
    folders: connection.folders,
  });
  return saved;
}

/** The folder rules this approval keeps, which the account can narrow but never lift. */
const pathList = (paths: string[]) => paths.map(consentLabel).join(", ");
function folderFacts(folders: FolderRules): string {
  const list = pathList;
  return [
    folders.allow.length ? `\nAllowed folders: ${list(folders.allow)}` : "",
    folders.block.length ? `\nBlocked folders: ${list(folders.block)}` : "",
  ].join("");
}

function permissionQuestions(
  previous: Permissions,
  chosen: Permissions
): string[] {
  const questions: string[] = [];
  if (chosen.terminal === "full" && previous.terminal !== "full") {
    questions.push(terminalQuestion());
  }
  if (chosen.desktop && !previous.desktop) {
    questions.push(separatePermissionQuestion("desktop"));
  }
  if (chosen.mcp && !previous.mcp) {
    questions.push(separatePermissionQuestion("mcp"));
  }
  return questions;
}

/** Turns one menu row on or off, keeping the rest of the grant. */
export function withRow(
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
