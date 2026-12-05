import { consentLabel } from "../shared/consent-label";
import type { Permissions } from "../shared/permissions";
import { api } from "./api";
import { ask } from "./consent-dialog";
import { withInteraction } from "./local-interaction";
import { localOperations } from "./local-protocol";
import { terminalQuestion, separatePermissionQuestion } from "./prompt";
import type { Config } from "./state";

export async function changeLocalPermissions(
  config: Config,
  grantId: string,
  permissions: Permissions
) {
  const { connections } = localOperations["connections.list"].output.parse(
    await api("/api/device/connections", config.token, {}, config.url)
  );
  const connection = connections.find((c) => c.grantId === grantId);
  if (!connection) {
    throw new Error("connection_inactive");
  }
  const chosen = { ...permissions };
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
        const context = `${consentLabel(connection.agentName)} (unverified) on ${consentLabel(config.name)}; until you revoke it.`;
        if ((await ask(`${context}\n\n${question}`)) !== true) {
          throw new Error("local_approval_denied");
        }
      }
    });
  }
  return localOperations["connections.permissions"].output.parse(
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
