import { Eye, FolderPen, ShieldAlert, SlidersHorizontal } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { grants, permissionsSchema } from "../../src/shared/permissions";
import type { Permissions } from "../lib/connection-client";
import { cn } from "../lib/utils";
import { PermissionPanel } from "./permission-panel";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";

export type Level = "look" | "work" | "full" | "custom";
const levels: ReadonlySet<string> = new Set(["look", "work", "full", "custom"]);
export const levelTitles: Record<Level, string> = {
  look: "Look around",
  work: "Get work done",
  full: "Full computer",
  custom: "Custom",
};

interface Context {
  requested: Permissions;
  /** What the connection holds now. Desktop and MCP only ever narrow here. */
  current: Permissions;
  temporary: boolean;
}

/**
 * What each level saves from the setup page. The setup page can't grant full
 * Terminal, Desktop or MCP: "Full computer" keeps the Desktop and MCP the agent
 * asked for, and the computer asks about each one before granting it.
 */
function levelPermissions(
  level: Exclude<Level, "custom">,
  { requested, current }: Context
): Permissions {
  const none: Permissions = {
    read: "off",
    write: "off",
    terminal: "off",
    browser: false,
    desktop: false,
    mcp: false,
  };
  if (level === "look") {
    return { ...none, read: requested.read };
  }
  const work: Permissions = {
    ...none,
    read: requested.read,
    write: requested.write,
    terminal: requested.terminal === "off" ? "off" : "sandboxed",
    browser: requested.browser,
  };
  return level === "work"
    ? work
    : { ...work, desktop: current.desktop, mcp: current.mcp };
}

const unavailable: Record<Level, (context: Context) => string | null> = {
  look: ({ requested }) =>
    grants(requested, "read") ? null : "This agent didn’t ask to read files.",
  work: ({ requested }) =>
    grants(requested, "write") ||
    grants(requested, "terminal") ||
    requested.browser
      ? null
      : "This agent only asked to read files.",
  full: ({ current, temporary }) => {
    if (temporary) {
      return "Not available for temporary connections.";
    }
    return current.desktop || current.mcp
      ? null
      : "This agent didn’t ask for Desktop control or MCP servers.";
  },
  custom: () => null,
};

function fileWords(permissions: Permissions): string[] {
  const read = grants(permissions, "read");
  const write = grants(permissions, "write");
  if (read && write) {
    return ["read and change files"];
  }
  return read ? ["read files"] : write ? ["change files"] : [];
}

/** "a, b and c" */
function listPhrase(parts: string[]) {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function levelDetail(level: Level, { requested, current }: Context): string {
  if (level === "look") {
    return "Read files on this computer. It can’t change anything, run commands or open a browser.";
  }
  if (level === "custom") {
    return "Pick files, Terminal, browser and other tools yourself.";
  }
  const saves = levelPermissions("work", {
    requested,
    current,
    temporary: false,
  });
  const work = [
    ...fileWords(saves),
    ...(grants(saves, "terminal") ? ["run commands in a sandbox"] : []),
    ...(saves.browser ? ["use Hither’s own browser"] : []),
  ];
  if (level === "work") {
    const sentence = listPhrase(work);
    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
  }
  const extra = [
    ...(current.desktop ? ["control of your screen and apps"] : []),
    ...(current.mcp ? ["the MCP servers from your other AI apps"] : []),
  ];
  return `Everything above, plus ${extra.join(", plus ")}. These run outside the sandbox, and your computer asks you about each one.`;
}

const levelIcons: Record<Level, ReactNode> = {
  look: <Eye size={18} />,
  work: <FolderPen size={18} />,
  full: <ShieldAlert size={18} />,
  custom: <SlidersHorizontal size={18} />,
};

function LevelOption({
  level,
  context,
  selected,
  onSelect,
  children,
}: {
  level: Level;
  context: Context;
  selected: boolean;
  onSelect: (level: Level) => void;
  children?: ReactNode;
}) {
  const reason = unavailable[level](context);
  const risky = level === "full";
  return (
    <div
      className={cn(
        "rounded-lg border transition-colors has-[:focus-visible]:ring-3",
        risky
          ? "has-[:focus-visible]:ring-destructive/25 border-destructive/35 bg-destructive/5 has-[:checked]:border-destructive has-[:checked]:bg-destructive/10"
          : "bg-card has-[:focus-visible]:ring-ring/50 has-[:checked]:border-primary has-[:checked]:bg-primary/5",
        reason && "opacity-55"
      )}
    >
      <label
        className={cn(
          "flex items-start gap-3.5 p-4",
          reason ? "cursor-not-allowed" : "cursor-pointer"
        )}
      >
        <input
          type="radio"
          name="access-level"
          value={level}
          checked={selected}
          disabled={Boolean(reason)}
          onChange={() => {
            onSelect(level);
          }}
          className="peer sr-only"
        />
        <span
          className={cn(
            "mt-0.5 flex-none",
            risky ? "text-destructive" : "text-muted-foreground"
          )}
          aria-hidden="true"
        >
          {levelIcons[level]}
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5 leading-snug">
          <strong className="text-base font-semibold">
            {levelTitles[level]}
          </strong>
          <small className="text-muted-foreground text-sm">
            {reason ?? levelDetail(level, context)}
          </small>
        </span>
        <span
          className={cn(
            "border-border mt-1 size-[18px] flex-none rounded-full border-2 transition-[border] peer-checked:border-6",
            risky
              ? "peer-checked:border-destructive"
              : "peer-checked:border-primary"
          )}
          aria-hidden="true"
        />
      </label>
      {children}
    </div>
  );
}

function selectedAccess(
  level: Level | null,
  custom: Permissions,
  context: Context
) {
  if (!level) {
    return null;
  }
  const value = level === "custom" ? custom : levelPermissions(level, context);
  return { level, value, commands: grants(value, "terminal") };
}

function ApprovalNotice({
  commands,
  accessEnds,
}: {
  commands: boolean | undefined;
  accessEnds: ReactNode;
}) {
  return (
    <p className="text-muted-foreground mt-4 text-sm">
      Nothing runs until you approve on the machine.{" "}
      {commands && (
        <>Commands run under your user account until {accessEnds}.</>
      )}
    </p>
  );
}

export function AccessLevels({
  requested,
  current,
  temporary,
  accessEnds,
  save,
  cancel,
  cancelling,
  cancelError,
}: {
  requested: Permissions;
  current: Permissions;
  temporary: boolean;
  /** When commands stop running as this user, in words. */
  accessEnds: ReactNode;
  save: (level: Level, value: Permissions) => Promise<void>;
  cancel: () => void;
  cancelling: boolean;
  cancelError?: string;
}) {
  const context = { requested, current, temporary };
  const [selected, setSelected] = useState<Level | null>(null);
  // Follows the connection's permissions until the person edits them here.
  const [draft, setDraft] = useState<Permissions | null>(null);
  const custom = draft ?? current;
  const choice = selectedAccess(selected, custom, context);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const option = (level: Level, children?: ReactNode) => (
    <LevelOption
      level={level}
      context={context}
      selected={selected === level}
      onSelect={setSelected}
    >
      {children}
    </LevelOption>
  );
  async function confirm(level: Level, permissions: Permissions) {
    setSaving(true);
    setError(undefined);
    try {
      await save(level, permissions);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="mb-7" aria-labelledby="level-heading">
      <h2 id="level-heading" className="mb-3 font-sans text-base font-semibold">
        What it may do
      </h2>
      <div
        className="grid gap-2.5"
        role="radiogroup"
        aria-labelledby="level-heading"
      >
        {option("look")}
        {option("work")}
        <p className="text-muted-foreground border-border mt-2 border-t pt-4 text-xs">
          Broader access, confirmed again on your computer
        </p>
        {option("full")}
        <div className="mt-1">
          {option(
            "custom",
            selected === "custom" && (
              <div className="px-4 pb-4">
                <PermissionPanel
                  value={custom}
                  onChange={setDraft}
                  temporary={temporary}
                  requested={requested}
                  saved={current}
                  shellChoice={false}
                />
              </div>
            )
          )}
        </div>
      </div>
      <ApprovalNotice commands={choice?.commands} accessEnds={accessEnds} />
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="lg"
          variant={selected === "full" ? "destructive" : "default"}
          disabled={!selected || saving}
          onClick={async () => {
            if (choice) {
              await confirm(choice.level, choice.value);
            }
          }}
        >
          {continueLabel(saving, selected)}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="ghost"
          disabled={cancelling}
          onClick={cancel}
        >
          {cancelling ? "Cancelling…" : "Cancel"}
        </Button>
      </div>
      {(error ?? cancelError) && (
        <Alert className="mt-3" role="alert" variant="destructive">
          <AlertDescription>{error ?? cancelError}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function continueLabel(saving: boolean, selected: Level | null) {
  if (saving) {
    return "Saving…";
  }
  return selected
    ? `Continue with ${levelTitles[selected]}`
    : "Choose what it may do";
}

function isLevel(value: unknown): value is Level {
  return typeof value === "string" && levels.has(value);
}

interface Chosen {
  level: Level;
  /** What the server saved for that level. */
  permissions: Permissions;
}

function readChosen(text: string | null): Chosen | null {
  try {
    const value = JSON.parse(text ?? "null") as {
      level?: unknown;
      permissions?: unknown;
    } | null;
    const permissions = permissionsSchema.safeParse(value?.permissions);
    return isLevel(value?.level) && permissions.success
      ? { level: value.level, permissions: permissions.data }
      : null;
  } catch {
    return null;
  }
}

function samePermissions(a: Permissions, b: Permissions) {
  return (Object.keys(a) as (keyof Permissions)[]).every(
    (key) => a[key] === b[key]
  );
}

// Choices made while sessionStorage is blocked, kept until the page reloads.
const unstored = new Map<string, string | null>();
const chosenListeners = new Set<() => void>();

function subscribeChosen(listener: () => void) {
  chosenListeners.add(listener);
  return () => {
    chosenListeners.delete(listener);
  };
}

function readStored(key: string): string | null {
  if (unstored.has(key)) {
    return unstored.get(key) ?? null;
  }
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The level confirmed for one request, kept for this tab so a reload doesn't
 * ask again. It only counts while the connection still holds what that level
 * saved; a change from another tab asks again. Blocked storage asks again too.
 */
export function useChosenLevel(requestId: string, current: Permissions) {
  const key = `hither-access-level:${requestId}`;
  const text = useSyncExternalStore(
    subscribeChosen,
    () => readStored(key),
    () => null
  );
  const chosen = readChosen(text);
  function choose(next: Chosen | null) {
    const value = next ? JSON.stringify(next) : null;
    try {
      if (value) {
        sessionStorage.setItem(key, value);
      } else {
        sessionStorage.removeItem(key);
      }
      unstored.delete(key);
    } catch {
      // Without storage the choice lasts until the page reloads.
      unstored.set(key, value);
    }
    for (const listener of chosenListeners) {
      listener();
    }
  }
  const level =
    chosen && samePermissions(chosen.permissions, current)
      ? chosen.level
      : null;
  return [level, choose] as const;
}
