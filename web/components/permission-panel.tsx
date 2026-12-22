import {
  Blocks,
  ChevronDown,
  FileText,
  Globe,
  Monitor,
  SquareTerminal,
} from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { grants } from "../../src/shared/permissions";
import type { Permissions } from "../../src/shared/permissions";
import { Checkbox } from "./ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";
import { Switch } from "./ui/switch";

export type Capability = keyof Permissions;
const allCapabilities: Capability[] = [
  "read",
  "write",
  "terminal",
  "browser",
  "mcp",
  "desktop",
];

// Desktop and MCP servers are granted on the computer, so the setup page can
// untick them but never tick or restore them.
const localOnly = (cap: Capability) => cap === "mcp" || cap === "desktop";

interface Props {
  value: Permissions;
  onChange: (value: Permissions) => void;
  /** Temporary connections use sandboxed Terminal only. */
  temporary?: boolean;
  accessExpiresAt?: number | null;
  /** Capabilities the agent asked for; others stay off. */
  requested?: Permissions;
  /** What the connection holds now, when edits wait for a save. */
  saved?: Permissions;
  disabled?: boolean;
  /** Show the Terminal sandbox choice (hidden for device-wide limits). */
  shellChoice?: boolean;
  /** Row titles that start expanded. */
  openRows?: readonly string[];
}

const noOpenRows: readonly string[] = [];

export function PermissionPanel({
  value,
  onChange,
  temporary = false,
  accessExpiresAt,
  requested,
  saved,
  disabled = false,
  shellChoice = true,
  openRows = noOpenRows,
}: Props) {
  const on = new Set(allCapabilities.filter((cap) => grants(value, cap)));
  const offered = (cap: Capability) =>
    !(localOnly(cap) && temporary) &&
    !(localOnly(cap) && !!requested && !grants(saved ?? value, cap)) &&
    (!requested || grants(requested, cap));
  function set(caps: Capability[], enabled: boolean) {
    let next = { ...value };
    for (const cap of caps) {
      next = withCapability(next, cap, enabled && offered(cap));
    }
    onChange(next);
  }

  const row = (caps: Capability[]) => ({
    state: rowState(caps.filter(offered), on),
    available: caps.some(offered),
    toggle: (enabled: boolean) => {
      set(caps, enabled);
    },
  });
  const rowProps = (title: string, caps: Capability[]) => ({
    title,
    ...row(caps),
    disabled,
    initiallyOpen: openRows.includes(title),
  });
  return (
    <div
      className="bg-border grid gap-px overflow-hidden rounded-[12px] border"
      role="group"
      aria-label="What this agent can use"
    >
      <PermissionRow
        icon={<FileText size={16} />}
        summary={filesSummary(on)}
        {...rowProps("Files", ["read", "write"])}
      >
        <SubSwitch
          label="Find and read files"
          detail="Open documents and copy them to the agent."
          checked={on.has("read")}
          available={offered("read")}
          disabled={disabled}
          onChange={(enabled) => {
            set(["read"], enabled);
          }}
        />
        <SubSwitch
          label="Create and change files"
          detail="Write, edit and save files the agent sends."
          checked={on.has("write")}
          available={offered("write")}
          disabled={disabled}
          onChange={(enabled) => {
            set(["write"], enabled);
          }}
        />
      </PermissionRow>
      <PermissionRow
        icon={<SquareTerminal size={16} />}
        summary={terminalSummary(
          on.has("terminal"),
          value.terminal === "full" ? "full" : "sandboxed",
          temporary,
          accessExpiresAt
        )}
        {...rowProps("Terminal", ["terminal"])}
      >
        <TerminalDetails
          temporary={temporary}
          shellChoice={shellChoice}
          enabled={on.has("terminal")}
          disabled={disabled}
          shell={value.terminal === "full" ? "full" : "sandboxed"}
          onShell={(shell) => {
            onChange({ ...value, terminal: shell });
          }}
        />
      </PermissionRow>
      <PermissionRow
        icon={<Globe size={16} />}
        summary={on.has("browser") ? "Hither’s own browser" : "Off"}
        {...rowProps("Browser", ["browser"])}
      >
        <p className="text-muted-foreground text-[0.8125rem]">
          The agent uses Hither’s browser with your default sign-in copy, if you
          have one. Copy sign-ins in the Hither window or with{" "}
          <code>hither browser</code>.
        </p>
      </PermissionRow>
      <PermissionRow
        icon={<Blocks size={16} />}
        summary={localSummary(
          !!requested,
          value.mcp,
          "Servers already on this computer"
        )}
        {...rowProps("MCP servers", ["mcp"])}
      >
        <p className="text-muted-foreground text-[0.8125rem]">
          Lets the agent use tools you've already set up for Claude, Codex,
          Cursor or Windsurf on this computer, such as a design app or company
          tool. MCP servers run outside the Terminal sandbox with their saved
          credentials. Approve them separately on this computer for a lasting
          connection.
        </p>
      </PermissionRow>
      <PermissionRow
        icon={<Monitor size={16} />}
        summary={localSummary(
          !!requested,
          value.desktop,
          "Any app and the screen"
        )}
        {...rowProps("Desktop", ["desktop"])}
      >
        <p className="text-muted-foreground text-[0.8125rem]">
          Desktop control can see the screen and operate any app as this user.
          Approve it separately on this computer for a lasting connection.
        </p>
      </PermissionRow>
    </div>
  );
}

/** Turning a capability on keeps its existing reach; files default to all. */
function withCapability(
  value: Permissions,
  cap: Capability,
  enabled: boolean
): Permissions {
  if (enabled && grants(value, cap)) {
    return value;
  }
  if (cap === "terminal") {
    return { ...value, terminal: enabled ? "sandboxed" : "off" };
  }
  if (cap === "read" || cap === "write") {
    return { ...value, [cap]: enabled ? "all" : "off" };
  }
  return { ...value, [cap]: enabled };
}

function terminalSummary(
  enabled: boolean,
  shell: Permissions["terminal"],
  temporary: boolean,
  accessExpiresAt?: number | null
) {
  if (enabled && temporary && accessExpiresAt) {
    return `Sandboxed. The agent can run commands as this user until ${new Date(accessExpiresAt).toLocaleString()}.`;
  }
  if (!enabled) {
    return "Off";
  }
  return shell === "full" ? "Full access" : "Sandboxed";
}

function TerminalDetails({
  temporary,
  shellChoice,
  enabled,
  disabled,
  shell,
  onShell,
}: {
  temporary: boolean;
  shellChoice: boolean;
  enabled: boolean;
  disabled: boolean;
  shell: Permissions["terminal"];
  onShell: (shell: Permissions["terminal"]) => void;
}) {
  if (temporary) {
    return (
      <p className="text-muted-foreground text-[0.8125rem]">
        Temporary commands run in a sandbox. Full access is unavailable.
      </p>
    );
  }
  if (!shellChoice) {
    return null;
  }
  return (
    <SubSwitch
      label="Keep commands in a sandbox"
      detail="Commands read and change files only where Files allows, plus temporary storage, and can use public internet hostnames. .env files and known credential, startup and tool-config files are blocked; secrets saved elsewhere may still be readable."
      checked={shell !== "full"}
      available={enabled}
      disabled={disabled}
      onChange={(sandboxed) => {
        onShell(sandboxed ? "sandboxed" : "full");
      }}
    />
  );
}

function rowState(caps: Capability[], on: Set<Capability>) {
  const count = caps.filter((cap) => on.has(cap)).length;
  if (!count) {
    return "off" as const;
  }
  return count === caps.length ? ("on" as const) : ("mixed" as const);
}

function filesSummary(on: Set<Capability>) {
  if (on.has("read") && on.has("write")) {
    return "Read and change";
  }
  if (on.has("read")) {
    return "Read only";
  }
  if (on.has("write")) {
    return "Change only";
  }
  return "Off";
}

function PermissionRow({
  icon,
  title,
  summary,
  state,
  available,
  toggle,
  disabled,
  initiallyOpen,
  children,
}: {
  icon: ReactNode;
  title: string;
  summary: string;
  state: "on" | "off" | "mixed";
  available: boolean;
  toggle: (enabled: boolean) => void;
  disabled: boolean;
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const mixedLabel = useId();
  return (
    <Collapsible asChild defaultOpen={initiallyOpen}>
      <section
        className="permission-row group/row bg-card"
        data-access={available ? state : "unavailable"}
      >
        <div className="flex items-center gap-1 pl-3.5">
          <div className="relative flex shrink-0 items-center">
            <Switch
              aria-label={title}
              aria-describedby={state === "mixed" ? mixedLabel : undefined}
              checked={state === "on"}
              disabled={disabled || !available}
              onCheckedChange={toggle}
            />
            {state === "mixed" && (
              <span
                id={mixedLabel}
                className="text-muted-foreground absolute top-full w-full text-center text-[0.75rem]"
              >
                Some
              </span>
            )}
          </div>
          <CollapsibleTrigger className="group/expand flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-[11px] pr-3.5 pl-2 text-left">
            <span className="bg-secondary text-foreground grid size-7.5 flex-none place-items-center rounded-[8px] group-data-[access=off]/row:opacity-45 group-data-[access=unavailable]/row:opacity-45">
              {icon}
            </span>
            <span className="grid min-w-0 leading-[1.35]">
              <strong className="text-[0.875rem] font-semibold">{title}</strong>
              <small className="text-muted-foreground text-[0.78125rem]">
                {summary}
              </small>
            </span>
            <ChevronDown
              size={16}
              className="text-muted-foreground ml-auto transition-transform duration-200 ease-[ease] group-aria-expanded/expand:rotate-180"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="mr-3.5 mb-3 ml-[25px] grid gap-2.5 border-l py-0.5 pl-[22px]">
          {children}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function SubSwitch({
  label,
  detail,
  checked,
  available,
  disabled,
  onChange,
}: {
  label: string;
  detail: string;
  checked: boolean;
  available: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled || !available}
        onCheckedChange={(next) => {
          onChange(next === true);
        }}
      />
      <label htmlFor={id} className="grid cursor-pointer leading-[1.4]">
        <strong className="text-[0.875rem] font-medium">{label}</strong>
        <small className="text-muted-foreground text-[0.78125rem]">
          {available ? detail : "Not requested by this agent."}
        </small>
      </label>
    </div>
  );
}

function localSummary(setup: boolean, enabled: boolean, granted: string) {
  if (!enabled) {
    return "Off";
  }
  return setup ? "Asked on this computer" : granted;
}
