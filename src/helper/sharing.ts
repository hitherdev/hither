import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import {
  describeFileAccess,
  noFolderRules,
  withinPermissions,
} from "../shared/permissions";
import type { FolderRules, Permissions } from "../shared/permissions";
import type { Sharing } from "../shared/sharing";
import { api } from "./api";
import { reviewAccess, selectInTerminal } from "./approval-window";
import type { Option } from "./approval-window";
import { approvals, recordSharing } from "./approvals";
import { serviceIcon } from "./brand";
import { inventory, serverFingerprints } from "./mcp";
import type { Config } from "./state";

/**
 * What the machine's account may give other agents from its Connect screen,
 * without another visit here. Asked one item at a time at the machine:
 * nothing is shared unless the person says yes to it, and MCP access is a
 * choice of servers, never the whole category.
 */
export interface SharingChoice {
  permissions: Permissions | null;
  /** Machine-wide shared file access has no folder rules beyond the default blocks. */
  folders: FolderRules;
  /** Each chosen server as it was when asked; kept only on this machine. */
  fingerprints: Record<string, string>;
  mcpServers: Sharing["mcpServers"];
}

const none: Permissions = {
  read: "off",
  write: "off",
  terminal: "off",
  browser: false,
  desktop: false,
  mcp: false,
};

/** Each question and what a yes adds, in the order asked. */
type Question = [string, Partial<Permissions>];
function capabilityQuestions(): Question[] {
  const windows = process.platform === "win32";
  const sandboxed: Question[] = windows
    ? []
    : [["Share Terminal inside the sandbox?", { terminal: "sandboxed" }]];
  return [
    ["Share Files: read anywhere this user can?", { read: "all" }],
    ["Share Files: change anywhere this user can?", { write: "all" }],
    ...sandboxed,
    [
      windows
        ? "Share Terminal? Windows has no sandbox, so commands run with this user's full access."
        : "Share Terminal outside the sandbox? It can read saved credentials and reach local network addresses.",
      { terminal: "full" },
    ],
    ["Share the Hither browser and its signed-in sites?", { browser: true }],
    [
      "Share desktop control? It can see the screen and operate any app as this user.",
      { desktop: true },
    ],
  ];
}

/**
 * The grant approved in the same step, when sharing is offered while pairing
 * an agent: nothing it does not reach is offered, and the first question says
 * the account also gets to see and narrow agent access here.
 */
export interface SharingBound {
  permissions: Permissions;
  /** The MCP servers the grant reaches, or null for every enabled server. */
  mcpServers: string[] | null;
  /** True when this choice also makes the account the machine's account. */
  manages: boolean;
}

const captions: Record<string, Pick<Option, "icon" | "caption" | "detail">> = {
  read: {
    icon: "ui-folder",
    caption: "Read files",
    detail: "Anything you can open",
  },
  write: {
    icon: "ui-folder",
    caption: "Change files",
    detail: "Anything you can edit",
  },
  sandboxed: {
    icon: "ui-terminal",
    caption: "Commands",
    detail: "In a sandbox",
  },
  full: {
    icon: "ui-terminal",
    caption: "Commands without a sandbox",
    detail: "Saved passwords and local network",
  },
  browser: {
    icon: "ui-globe",
    caption: "Agent browser",
    detail: "Tabs and sign-ins",
  },
  desktop: {
    icon: "ui-monitor",
    caption: "Desktop control",
    detail: "Sees the screen and uses any app",
  },
};

function addCapabilities(options: Option[], bound?: SharingBound) {
  const capabilities = capabilityQuestions().filter(
    ([, grant]) =>
      !bound || withinPermissions(bound.permissions, { ...none, ...grant })
  );
  for (const [label, grant] of capabilities) {
    const id = grant.terminal ?? Object.keys(grant)[0]!;
    const requires =
      bound && (id === "full" || id === "desktop") ? ["share", id] : ["share"];
    options.push({
      id: `share-${id}`,
      ...captions[id],
      label,
      requires,
      group: grant.terminal ? "terminal" : undefined,
    });
  }
  return capabilities;
}

/** Offer only choices within the local grant. The helper maps selections back to permissions. */
export async function sharingForm(email: string, bound?: SharingBound) {
  const options: Option[] = [
    {
      id: "share",
      label: introQuestion(email, bound),
      caption: `Let ${consentLabel(email)} add agents remotely`,
      detail: bound?.manages
        ? "They can also see, limit and remove agents"
        : "Without another visit to this machine",
    },
  ];
  const capabilities = addCapabilities(options, bound);
  const includeServers = !bound || bound.permissions.mcp;
  const fingerprints = includeServers ? await serverFingerprints() : {};
  const servers = includeServers ? await inventory() : [];
  const available = servers.filter(
    (s) =>
      s.state === "ready" &&
      (!bound?.mcpServers || bound.mcpServers.includes(s.id))
  );
  for (const server of available) {
    options.push({
      id: `server-${server.id}`,
      label: serverQuestion(server),
      icon: serviceIcon(server.name, server.endpoint),
      caption: consentLabel(server.name),
      detail: server.endpoint
        ? `${consentLabel(server.endpoint)} · May share company data`
        : `${server.sources.map(consentLabel).join(" · ")} · Saved sign-in`,
      requires: bound ? ["share", "mcp"] : ["share"],
    });
  }
  function choice(selected: Set<string>): SharingChoice {
    const permissions = { ...none };
    if (selected.has("share")) {
      for (const [, grant] of capabilities) {
        const id = grant.terminal ?? Object.keys(grant)[0]!;
        if (selected.has(`share-${id}`)) {
          Object.assign(permissions, grant);
        }
      }
    }
    const mcpServers = available
      .filter((s) => selected.has("share") && selected.has(`server-${s.id}`))
      .map(({ id, name }) => ({ id, name }));
    permissions.mcp = mcpServers.length > 0;
    return {
      permissions: Object.values(permissions).some(
        (v) => v !== false && v !== "off"
      )
        ? permissions
        : null,
      folders: noFolderRules,
      mcpServers,
      fingerprints,
    };
  }
  return { options: options.length === 1 ? [] : options, choice };
}

function serverQuestion(server: Awaited<ReturnType<typeof inventory>>[number]) {
  const where = server.endpoint
    ? `at ${consentLabel(server.endpoint)}, with the sign-in its app configured. Company data may pass to the agent`
    : `found in ${server.sources.map(consentLabel).join(" and ")}, with its saved credentials`;
  return `Share the MCP server ${consentLabel(server.name)}, ${where}?`;
}

export async function askSharing(
  email: string,
  machine: string,
  gui: boolean,
  bound?: SharingBound
): Promise<SharingChoice> {
  const context = `${consentLabel(email)} on ${consentLabel(machine)}. Agents connected this way get only what you mark here, and you can lower or stop it at any time with hither sharing.`;
  if (gui) {
    const form = await sharingForm(email, bound);
    const selected = await reviewAccess({
      title: "Remote approvals",
      icon: "hither",
      subtitle: `${consentLabel(email)} · ${consentLabel(machine)}`,
      footnote: "Turn everything off to stop sharing",
      options: form.options,
      submit: "Save changes",
    });
    if (!selected) {
      throw new Error("local_approval_denied");
    }
    return form.choice(selected);
  }
  const form = await sharingForm(email, bound);
  return form.choice(await selectInTerminal(context, form.options));
}

function introQuestion(email: string, bound?: SharingBound): string {
  if (!bound) {
    return "Let this account connect other agents to this machine without another visit here?";
  }
  const manages = bound.manages
    ? " This account can also see connected agents and reduce or revoke their access."
    : "";
  return `Also let ${consentLabel(email)} connect its other agents to this machine later, without another visit here? Select what they can use.${manages}`;
}

/** One line per shared item, exactly as the Connect screen will offer it. */
export function describeSharing(
  choice: Pick<SharingChoice, "permissions" | "mcpServers">
): string {
  const p = choice.permissions;
  if (!p) {
    return "Remote approvals are off: other agents need setup at this machine.";
  }
  return [
    `Files: ${describeFileAccess(p) ?? "Off"}`,
    `Terminal: ${p.terminal}`,
    `Browser: ${p.browser ? "On" : "Off"}`,
    `Desktop: ${p.desktop ? "On" : "Off"}`,
    `MCP servers: ${choice.mcpServers.length ? choice.mcpServers.map((s) => consentLabel(s.name)).join(", ") : "None"}`,
  ].join("\n");
}

/** Tells the Worker a limit; one it already holds is answered as stale. */
async function deliverSharing(config: Config, sharing: Sharing) {
  try {
    await api("/api/device/sharing", config.token, sharing, config.url);
  } catch (error) {
    if (
      !(error instanceof Error && error.message === "sharing_revision_stale")
    ) {
      throw error;
    }
  }
}

/**
 * Saves the limit here first, so lowering or stopping applies at once, then
 * tells the Worker, which narrows or ends the account's remote grants. A Stop
 * the Worker may have missed is resent before sharing starts again, or the
 * Worker would carry the grants it should have ended into the new revision.
 */
export async function saveSharing(
  config: Config,
  account: string,
  choice: SharingChoice
): Promise<Sharing> {
  const previous = (await approvals()).sharing;
  if (previous && !previous.permissions && choice.permissions) {
    await deliverSharing(config, previous);
  }
  const sharing = await recordSharing(
    account,
    choice.permissions,
    choice.mcpServers,
    choice.folders,
    choice.fingerprints
  );
  await api("/api/device/sharing", config.token, sharing, config.url);
  return sharing;
}

/**
 * Stops remote approvals for the account this machine trusts. Returns false
 * when they were already off here, after resending that Stop to the Worker.
 */
export async function stopSharing(config: Config): Promise<boolean> {
  const current = (await approvals()).sharing;
  if (!current) {
    return false;
  }
  if (!current.permissions) {
    await deliverSharing(config, current);
    return false;
  }
  await saveSharing(config, current.account, {
    permissions: null,
    mcpServers: [],
    folders: noFolderRules,
    fingerprints: {},
  });
  return true;
}

/** This helper's record beside the Worker's mirror, for the window and CLI. */
export async function sharingStatus(config: Config) {
  const { sharing, sharedFingerprints } = await approvals();
  const current = await serverFingerprints();
  // Shared servers whose definition changed since: paused until shared again.
  const changed = (sharing?.mcpServers ?? [])
    .filter((s) => (sharedFingerprints ?? {})[s.id] !== current[s.id])
    .map((s) => s.name);
  let account: { id: string; email: string; revision: number } | null = null;
  try {
    const listed = sharingMirror.parse(
      await api("/api/device/connections", config.token, {}, config.url)
    );
    ({ account } = listed);
  } catch {
    // Offline: the local record still applies, and is what calls are checked against.
  }
  return {
    sharing,
    changed,
    account,
    synced:
      account !== null &&
      sharing !== null &&
      account.id === sharing.account &&
      account.revision === sharing.revision,
  };
}
const sharingMirror = z.object({
  account: z
    .object({ id: z.string(), email: z.string(), revision: z.number() })
    .nullable(),
});
