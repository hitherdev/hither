import { z } from "zod";

import { describeFileAccess, permissionsSchema } from "../shared/permissions";
import type { Permissions } from "../shared/permissions";

const pairingPrompt = z.object({
  agentName: z.string(),
  accessExpiresAt: z.number().nullable(),
  requestedAccess: z.string(),
  permissions: permissionsSchema,
});

// Labels are self-declared. Never let a label write terminal control sequences.
function terminalText(value: string): string {
  // oxlint-disable-next-line no-control-regex -- Strip terminal controls from untrusted labels.
  return value.replaceAll(/[\u0000-\u001F\u007F-\u009F]/g, "");
}

function emphasis(
  text: string,
  tty = process.stdout.isTTY,
  noColor = process.env.NO_COLOR
): string {
  return tty && noColor === undefined ? `\u001B[1m${text}\u001B[0m` : text;
}

export function confirmationPrompt(prompt: string): string {
  return `\n  ${prompt.split("\n").join("\n  ")} [y/N] `;
}

function permissionRow(name: string, detail: string | null): string {
  return `  ${detail ? "✓" : "✗"} ${name.padEnd(12)} ${detail ?? "off"}`;
}

function terminalAccess(
  permissions: Permissions,
  platform: string,
  lasting: boolean
): string | null {
  if (permissions.terminal === "off") {
    return null;
  }
  if (platform === "win32" && lasting) {
    return "asked next (Windows has no sandbox)";
  }
  return permissions.terminal === "full" ? "full access" : "sandboxed";
}

export function terminalApproval(
  input: unknown,
  platform = process.platform
): "ask" | "sandboxed" {
  const pending = pairingPrompt.parse(input);
  if (
    pending.accessExpiresAt !== null ||
    pending.permissions.terminal === "off"
  ) {
    return "sandboxed";
  }
  if (["win32", "darwin", "linux"].includes(platform)) {
    return "ask";
  }
  return "sandboxed";
}

export function terminalQuestion(platform = process.platform): string {
  if (platform === "win32") {
    return "Also allow Terminal? Windows has no sandbox, so commands run with this user's full access, including saved credentials and local network addresses.";
  }
  return "Also allow Terminal outside the sandbox? It can then read saved credentials and reach local network addresses.";
}

export function requesterName(input: unknown): string {
  const pending = pairingPrompt.parse(input);
  return pending.agentName;
}

export function connectionPrompt(
  input: unknown,
  computer: string,
  platform = process.platform
): string {
  const pending = pairingPrompt.parse(input);
  const access =
    pending.accessExpiresAt === null
      ? "until you revoke it"
      : `until ${new Date(pending.accessExpiresAt).toLocaleString()}`;
  const lines = [
    "",
    `  ${emphasis(`${terminalText(requesterName(pending))} wants to use this computer`)}`,
    "  (name given by the app, not verified)",
    "",
    `  Computer   ${terminalText(computer)}`,
    `  Access     ${access}`,
    "  Commands run as this user.",
    "",
  ];
  const { permissions } = pending;
  lines.push(
    permissionRow("Files", describeFileAccess(permissions)),
    permissionRow(
      "Terminal",
      terminalAccess(permissions, platform, pending.accessExpiresAt === null)
    ),
    permissionRow(
      "Browser",
      permissions.browser
        ? "only after a separate approval; every tab in the approved profile"
        : null
    ),
    permissionRow(
      "Desktop",
      permissions.desktop ? "screen and any app as this user" : null
    ),
    permissionRow(
      "MCP servers",
      permissions.mcp
        ? "outside the Terminal sandbox, with saved credentials"
        : null
    )
  );
  return lines.join("\n");
}

export function connectedPrompt(agent: string, computer: string): string {
  return `\n  ✓ Connected ${terminalText(agent)} to ${terminalText(computer)}`;
}

const errorMessages: Record<string, string> = {
  already_connected:
    "This agent is already connected to this machine. To change its access, open Hither.",
  code_already_used:
    "This setup code was just used. Ask the agent for a new setup command.",
  invalid_or_expired_code:
    "This setup code is invalid or has expired. Ask the agent for a new setup command.",
  code_required:
    "A setup code is required. Copy the complete setup command from the agent.",
  pairing_code_required:
    "A setup code is required. Copy the complete setup command from the agent.",
  pairing_denied:
    "Connection declined. Run setup again if you want to allow it.",
  enrollment_denied:
    "Account enrollment declined. Run setup again if you want to allow it.",
  browser_import_denied:
    "Browser copy declined. Choose Copy sign-ins from in the tray Browser sign-ins menu, or run the import command again, if you want to allow it.",
  source_profile_missing:
    "The source browser profile is no longer available. Choose another profile from Copy sign-ins from in the tray Browser sign-ins menu.",
  browser_busy:
    "A browser call is still running. Wait for it to finish, then try again from the tray Browser sign-ins menu.",
  browser_copy_in_progress:
    "The browser copy is being changed. Wait for it to finish, then try again.",
  source_browser_running:
    "Quit the source browser before copying, then try again from the tray Browser sign-ins menu.",
  browser_import_empty:
    "No sign-ins could be copied. Some cookies may have expired or could not be decrypted.",
  browser_profile_restore_failed:
    "The previous browser copy could not be restored. Contact support before trying again.",
  safari_needs_full_disk_access:
    "Hither needs permission to read Safari data. Check macOS Privacy & Security, then retry from the tray Browser sign-ins menu.",
  browser_app_bound_encryption:
    "This browser protects its sign-ins with app-bound encryption. Sign in directly in the agent's browser instead.",
  browser_keychain_denied:
    "Keychain access was declined. Try copying again from the tray Browser sign-ins menu and allow access once.",
  browser_removal_denied:
    "Browser removal declined. Choose Remove copy in the tray Browser sign-ins menu, or run the removal command again, if you want to allow it.",
};

export function humanError(error: unknown, showCode = true): string {
  const message = error instanceof Error ? error.message : String(error);
  const [code = ""] = message.split(":");
  const explanation = errorMessages[code];
  if (explanation) {
    return showCode ? `${explanation} [${code}]` : explanation;
  }
  if (/^[a-z][a-z0-9_]+(?::|$)/.test(message) && !showCode) {
    return "This action could not finish. Try again; if it still fails, contact support.";
  }
  if (/^[a-z][a-z0-9_]+$/.test(message)) {
    return showCode
      ? `Setup could not finish. Run the command again; if it still fails, contact support. [${message}]`
      : "This action could not finish. Try again; if it still fails, contact support.";
  }
  return terminalText(message);
}

/** Desktop and MCP servers get their own local question on a lasting request. */
export function asksSeparately(
  input: unknown,
  capability: "desktop" | "mcp"
): boolean {
  const pending = pairingPrompt.parse(input);
  return pending.accessExpiresAt === null && pending.permissions[capability];
}

export function separatePermissionQuestion(
  capability: "desktop" | "mcp"
): string {
  return capability === "desktop"
    ? "Also allow desktop control? It can see the screen and operate any app as this user."
    : "Also allow local MCP servers? They run outside the Terminal sandbox with their saved credentials.";
}
