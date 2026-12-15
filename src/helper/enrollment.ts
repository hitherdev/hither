import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";

import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import {
  describeFileAccess,
  withinPermissions,
  narrowPermissions,
  noFolderRules,
  permissionsSchema,
} from "../shared/permissions";
import type { Permissions } from "../shared/permissions";
import type { Sharing } from "../shared/sharing";
import { api } from "./api";
import {
  approvePresentation,
  enrollmentPresentation,
  enrollmentRequest,
  pairingPresentation,
} from "./approval-presentation";
import { reviewAccess, selectInTerminal } from "./approval-window";
import type { Fact, Option } from "./approval-window";
import { commitSharing, prepareSharing, recordGrant } from "./approvals";
import { agentIcon } from "./brand";
import { localOperations } from "./local-protocol";
import { privacyStatus } from "./privacy";
import {
  separatePermissionQuestion,
  asksSeparately,
  connectedPrompt,
  requesterName,
  terminalApproval,
  terminalQuestion,
} from "./prompt";
import type { SharingChoice } from "./sharing";
import { askSharing, describeSharing, sharingForm } from "./sharing";
import { baseUrl, configPath, readConfig, saveConfig, stringOf } from "./state";
import type { Config } from "./state";

function normalizeSetupCode(value: string, prefix: "C" | "E"): string {
  const trimmed = value.trim();
  const match = new RegExp(`^${prefix}-([A-Fa-f0-9]{12})$`, "i").exec(trimmed);
  return match?.[1] ?? trimmed;
}

export async function enroll(rawCode: string, gui = false): Promise<void> {
  const code = normalizeSetupCode(rawCode, "E");
  const { existing, url } = await enrollmentContext();
  const pending = await api("/api/enrollment/inspect", null, { code }, url);
  if (existing && existing.url !== url) {
    throw new Error(
      "device_paired_to_different_service_use_separate_state_directory"
    );
  }
  // A separate choice: what this account may give other agents, item by item.
  const account = enrollmentAccount.parse(pending);
  const choice = await reviewEnrollment(
    pending,
    account.accountEmail,
    existing?.name ?? hostname(),
    gui
  );
  const sharing = await prepareSharing(
    account.accountId,
    choice.permissions,
    choice.mcpServers,
    choice.folders
  );
  await confirmEnrollment(code, existing, url, sharing);
  await commitSharing(sharing, choice.fingerprints);
  console.log(`Added ${hostname()} to your account.`);
  console.log(describeSharing(choice));
}
const enrollmentAccount = z
  .object({ accountId: z.string(), accountEmail: z.string() })
  .loose();
const approvedPairing = z
  .object({
    agentName: z.string(),
    permissions: permissionsSchema,
    accessExpiresAt: z.number().nullable().optional(),
  })
  .loose();
const activated = z
  .object({ grantId: z.string(), permissions: permissionsSchema })
  .loose();

/**
 * Records the connection the person just approved: no more than was shown,
 * with each separate answer, whatever the Worker replied.
 */
async function recordApproved(
  pending: unknown,
  reply: unknown,
  answers: { fullTerminal: boolean; desktop: boolean; mcp: boolean }
): Promise<void> {
  const shown = approvedPairing.parse(pending);
  const { grantId, permissions } = activated.parse(reply);
  await recordGrant(grantId, {
    agentName: shown.agentName,
    permissions: narrowPermissions(
      {
        ...shown.permissions,
        terminal: answers.fullTerminal ? "full" : shown.permissions.terminal,
        desktop: answers.desktop,
        mcp: answers.mcp,
      },
      permissions
    ),
    expiresAt: shown.accessExpiresAt ?? null,
    mcpServers: null,
    // A new connection has no folder rules until someone adds them.
    folders: noFolderRules,
  });
}

/** This machine's saved pairing, whose token only its own service may see. */
async function pairedMachine(): Promise<Config | null> {
  const existing = existsSync(configPath) ? await readConfig() : null;
  if (existing && existing.url !== baseUrl) {
    throw new Error(
      "device_paired_to_different_service_use_separate_state_directory"
    );
  }
  return existing;
}

export async function pair(rawCode: string, gui = false): Promise<void> {
  const code = normalizeSetupCode(rawCode, "C");
  if (!code) {
    throw new Error("pairing_code_required");
  }
  const existing = await pairedMachine();
  const name = existing?.name ?? hostname();
  const pending = await api("/api/pairings/inspect", existing?.token ?? null, {
    code,
    platform: process.platform,
  });
  const decision = await reviewPair(pending, existing, name, gui);
  if (!decision) {
    await api("/api/pairings/deny", null, { code });
    throw new Error("pairing_denied");
  }
  const { answers, offered } = decision;
  const result = await activate(
    existing,
    name,
    withSharing({ code, platform: process.platform, ...answers }, offered)
  );
  await recordApproved(pending, result, answers);
  console.log(connectedPrompt(requesterName(pending), name));
  await finishSharing(offered);
  await printMacDesktopPrivacyHint(answers.desktop);
}

const pairingAccount = z
  .object({
    guestConnection: z.boolean().optional(),
    account: z.object({ id: z.string(), email: z.string() }).nullish(),
  })
  .loose();

async function activate(
  existing: Config | null,
  name: string,
  body: Record<string, unknown>
) {
  if (existing) {
    return await api("/api/devices/grant", existing.token, body, existing.url);
  }
  const token = randomBytes(32).toString("hex");
  const registered = await api("/api/devices/register", null, {
    ...body,
    name,
    deviceToken: token,
  });
  await saveConfig({
    url: baseUrl,
    deviceId: stringOf(registered.deviceId, "device_id"),
    token,
    name,
  });
  return registered;
}

async function prepareOffer(id: string, choice: SharingChoice) {
  const sharing = await prepareSharing(
    id,
    choice.permissions,
    choice.mcpServers,
    choice.folders
  );
  return {
    sharing,
    fingerprints: choice.fingerprints,
    summary: describeSharing(choice),
  };
}

/** Who may be offered sharing, and whether it also makes them the manager. */
async function sharingOffer(pending: unknown, existing: Config | null) {
  const { guestConnection, account } = pairingAccount.parse(pending);
  if (
    !account ||
    guestConnection ||
    approvedPairing.parse(pending).accessExpiresAt != null
  ) {
    return null;
  }
  if (!existing) {
    return { account, manages: true };
  }
  const listed = await api(
    "/api/device/connections",
    existing.token,
    {},
    existing.url
  );
  const current = localOperations[
    "connections.list"
  ].output.shape.account.parse(listed.account);
  if (current && (current.id !== account.id || current.sharing)) {
    return null;
  }
  return { account, manages: current === null };
}

/** What was just approved, conservatively: the service may narrow, never widen. */
function pairingBound(
  pending: unknown,
  answers: { fullTerminal: boolean; desktop: boolean; mcp: boolean }
): Permissions {
  const shown = approvedPairing.parse(pending).permissions;
  let terminal: Permissions["terminal"] = "sandboxed";
  if (answers.fullTerminal) {
    terminal = "full";
  } else if (shown.terminal === "off" || process.platform === "win32") {
    terminal = "off";
  }
  return {
    ...shown,
    terminal,
    desktop: answers.desktop && shown.desktop,
    mcp: answers.mcp && shown.mcp,
  };
}

function withSharing<T extends object>(
  body: T,
  offered: { sharing: Sharing } | null
) {
  return offered ? { ...body, sharing: offered.sharing } : body;
}
async function finishSharing(
  offered: Awaited<ReturnType<typeof prepareOffer>> | null
) {
  if (offered) {
    await commitSharing(offered.sharing, offered.fingerprints);
    console.log("This account may also connect other agents here with:");
    console.log(offered.summary);
    console.log("Inspect, change or stop it with hither sharing.");
  }
}

async function printMacDesktopPrivacyHint(desktop: boolean): Promise<void> {
  if (!desktop || process.platform !== "darwin") {
    return;
  }
  try {
    const missing = (await privacyStatus()).filter(
      (row) => row.state === "denied"
    );
    if (missing.length === 0) {
      return;
    }
    const titles = missing.map((row) => row.title).join(" and ");
    console.log(
      `Desktop control still needs macOS ${titles} permission. Open System Settings > Privacy & Security, or open Needs attention in the Hither window; Hither detects the change automatically without restarting. Run hither doctor to verify.`
    );
  } catch {
    /* Non-blocking hint only. */
  }
}

async function enrollmentContext() {
  const existing = existsSync(configPath) ? await readConfig() : null;
  return {
    existing,
    url: process.env.HITHER_URL ?? existing?.url ?? baseUrl,
  };
}

async function confirmEnrollment(
  code: string,
  existing: Config | null,
  url: string,
  sharing: Sharing
): Promise<void> {
  const token = existing?.token ?? randomBytes(32).toString("hex");
  const confirmed = await api(
    "/api/enrollment/confirm",
    existing?.token ?? null,
    {
      code,
      name: hostname(),
      sharing,
      ...(existing ? {} : { deviceToken: token }),
    },
    url
  );
  if (!existing) {
    await saveConfig({
      url,
      deviceId: stringOf(confirmed.deviceId, "device_id"),
      token,
      name: hostname(),
    });
  }
}

function capitalized(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function pairForm(pending: unknown, name: string) {
  const shown = approvedPairing.parse(pending);
  const base = pairingBound(pending, {
    fullTerminal: false,
    desktop: false,
    mcp: false,
  });
  const files = describeFileAccess(base);
  const facts: Fact[] = [];
  if (files) {
    facts.push({
      icon: "ui-folder",
      label: "Files",
      value: capitalized(files),
    });
  }
  if (base.terminal !== "off") {
    facts.push({
      icon: "ui-terminal",
      label: "Commands",
      value: "In a sandbox",
    });
  }
  if (base.browser) {
    facts.push({
      icon: "ui-globe",
      label: "Agent browser",
      value: "Tabs and sign-ins",
    });
  }
  return {
    title: `Allow ${consentLabel(shown.agentName)}?`,
    icon: agentIcon(shown.agentName),
    subtitle: `Name unverified · ${consentLabel(name)}`,
    facts,
    footnote: shown.accessExpiresAt
      ? `Until ${new Date(shown.accessExpiresAt).toLocaleString()}`
      : "Until you remove it",
  };
}

function pairOptions(pending: unknown) {
  const options: Option[] = [];
  if (terminalApproval(pending) === "ask") {
    options.push({
      id: "full",
      label: terminalQuestion(),
      icon: "ui-terminal",
      ...(process.platform === "win32"
        ? { caption: "Run commands", detail: "Windows has no sandbox" }
        : {
            caption: "Commands without a sandbox",
            detail: "Saved passwords and local network",
          }),
    });
  }
  for (const id of ["desktop", "mcp"] as const) {
    if (asksSeparately(pending, id)) {
      options.push({
        id,
        label: separatePermissionQuestion(id),
        ...(id === "desktop"
          ? {
              icon: "ui-monitor",
              caption: "Desktop control",
              detail: "Sees the screen and uses any app",
            }
          : {
              icon: "ui-wrench",
              caption: "Local tools (MCP)",
              detail: "Uses their saved sign-ins",
            }),
      });
    }
  }
  return options;
}

async function futureAccess(
  pending: unknown,
  existing: Config | null,
  options: Option[]
) {
  const possible = {
    fullTerminal: options.some((o) => o.id === "full"),
    desktop: options.some((o) => o.id === "desktop"),
    mcp: options.some((o) => o.id === "mcp"),
  };
  const offer = await sharingOffer(pending, existing);
  const form = offer
    ? await sharingForm(offer.account.email, {
        permissions: pairingBound(pending, possible),
        mcpServers: null,
        manages: offer.manages,
      })
    : null;
  return { offer, form };
}

async function reviewPair(
  pending: unknown,
  existing: Config | null,
  name: string,
  gui: boolean
) {
  const options = pairOptions(pending);
  const { offer, form } = await futureAccess(pending, existing, options);
  const choices = form ? [...options, ...form.options] : options;
  const selected = gui
    ? await reviewAccess({
        ...pairForm(pending, name),
        options: choices,
        submit: "Allow connection",
      })
    : await pairInTerminal(pending, name, choices);
  if (!selected) {
    return null;
  }
  const answers = {
    fullTerminal: selected.has("full"),
    desktop: selected.has("desktop"),
    mcp: selected.has("mcp"),
  };
  if (!offer || !form) {
    return { answers, offered: null };
  }
  const choice = form.choice(selected);
  const offered = await boundedOffer(
    offer.account.id,
    choice,
    pairingBound(pending, answers)
  );
  return { answers, offered };
}

async function boundedOffer(
  account: string,
  choice: SharingChoice,
  bound: Permissions
) {
  if (!choice.permissions) {
    return null;
  }
  if (!withinPermissions(bound, choice.permissions)) {
    throw new Error("invalid_approval");
  }
  return await prepareOffer(account, choice);
}

async function pairInTerminal(
  pending: unknown,
  name: string,
  options: Option[]
) {
  if (
    !(await approvePresentation(
      pairingPresentation(pending, name),
      "Allow this connection?",
      false
    ))
  ) {
    return null;
  }
  const context = `${consentLabel(requesterName(pending))} (unverified) on ${consentLabel(name)}. Until revoked.`;
  return await selectInTerminal(context, options);
}

async function reviewEnrollment(
  pending: unknown,
  email: string,
  name: string,
  gui: boolean
) {
  if (gui) {
    const form = await sharingForm(email);
    const selected = await reviewAccess({
      title: "Manage this machine?",
      icon: "hither",
      subtitle: `${consentLabel(email)} · ${consentLabel(name)}`,
      facts: [
        {
          icon: "ui-settings",
          label: "Requests",
          value: enrollmentRequest(pending),
        },
      ],
      footnote: "Existing agents keep their access",
      options: form.options,
      submit: "Allow management",
    });
    if (!selected) {
      throw new Error("enrollment_denied");
    }
    return form.choice(selected);
  }
  if (
    !(await approvePresentation(
      enrollmentPresentation(pending, name),
      "Allow this account to manage agent access?",
      false
    ))
  ) {
    throw new Error("enrollment_denied");
  }
  return await askSharing(email, name, false);
}
