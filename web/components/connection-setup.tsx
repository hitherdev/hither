import {
  Check,
  ChevronDown,
  Link as LinkIcon,
  LoaderCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  ConnectionRequestError,
  connectionEnded,
} from "../lib/connection-client";
import type { ConnectionView, Permissions } from "../lib/connection-client";
import { Autosave } from "../lib/permission-autosave";
import type { AutosaveStatus } from "../lib/permission-autosave";
import { cn } from "../lib/utils";
import { useVisitor } from "../lib/visitor";
import { AccessLevels, levelTitles, useChosenLevel } from "./access-levels";
import { Dither } from "./brand";
import { CommandBlock } from "./console-common";
import type { CommandTone } from "./console-common";
import { MacDownload } from "./mac-download";
import { PermissionPanel } from "./permission-panel";
import { PlatformCommand } from "./platform-command";
import { RequesterName } from "./requester-name";
import {
  SiteHeader,
  SiteNavLink,
  finePrint,
  setupCard,
  sitePage,
  stepText,
  stepTitle,
} from "./site-chrome";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";

/** One layout for every setup page: temporary, signed-in and sign-in. */
export function ConnectionShell({
  wide = false,
  children,
}: {
  /** Room for the sign-in form beside its illustration. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={sitePage}>
      <SiteHeader>
        <SiteNavLink href="/docs/how-it-works">
          How connecting works
        </SiteNavLink>
      </SiteHeader>
      <main
        className={cn(
          "setup mx-auto px-6 pt-6 pb-16 max-md:px-4",
          wide ? "max-w-[1080px]" : "max-w-[720px]"
        )}
      >
        {children}
      </main>
    </div>
  );
}

export function SetupMessage({
  title,
  detail,
  children,
}: {
  title: string;
  detail: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="max-w-[34em] pt-[72px] pb-8">
      <Dither art="empty-dandelion" fit="contain" className="mb-5 h-40 w-33" />
      <h1 className="mb-3.5 text-[clamp(2rem,5vw,2.75rem)] leading-[1.1]">
        {title}
      </h1>
      <p className="text-muted-foreground text-[1.0625rem]">{detail}</p>
      {children}
    </section>
  );
}

const askCard =
  "relative mt-7 mb-2 overflow-hidden rounded-[20px] bg-[var(--art-bg)] px-9 py-8 max-[820px]:p-6";
const askTitle =
  "relative max-w-[62%] text-[clamp(2rem,5vw,2.875rem)] leading-[1.1] max-[820px]:max-w-none";
const askName = "text-primary font-normal";
const askText =
  "text-muted-foreground relative mt-2.5 max-w-[62%] max-[820px]:max-w-none";

type Step = "setup" | "connecting" | "connected";

/** Edits permissions locally and saves them shortly after the last change. */
function usePermissionDraft(
  initial: Permissions | undefined,
  save: ((value: Permissions) => Promise<Permissions>) | undefined
) {
  const [draft, setDraft] = useState<{
    value: Permissions | undefined;
    status: AutosaveStatus;
  }>({ value: initial, status: { state: "idle" } });
  // Callers pass a new closure each render; the queue always uses the latest.
  const saveRef = useRef(save);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Keeps the imperative Autosave callback pointing at the latest render's save handler.
  useEffect(() => {
    saveRef.current = save;
  });
  const autosave = useRef<Autosave<Permissions>>(undefined);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Cancels pending Autosave timers on unmount.
  useEffect(() => () => autosave.current?.cancel(), []);
  function change(next: Permissions) {
    const { current } = saveRef;
    if (!current) {
      setDraft({ value: next, status: { state: "idle" } });
      return;
    }
    autosave.current ??= new Autosave<Permissions>(
      next,
      async (value) => await (saveRef.current ?? current)(value),
      (value, status) => setDraft({ value, status })
    );
    autosave.current.change(next);
  }
  return { value: draft.value, status: draft.status, change };
}

const progressCopy = {
  saving: "Saving…",
  saved: "Saved. The agent will only get what’s ticked.",
};

// Only the client's own request errors are written for people; anything else
// (a dropped network, a bug) gets the generic line.
function saveFailure(error: unknown): string {
  return error instanceof ConnectionRequestError
    ? `Couldn’t save that change. ${error.message}`
    : "Couldn’t save that change. Check your connection and try again.";
}

/** Live access for a connected agent; each change saves shortly after. */
function PermissionStep({
  data,
  savePermissions,
}: {
  data: ConnectionView;
  savePermissions?: (value: Permissions) => Promise<Permissions>;
}) {
  // Mounted once connected, so the draft starts from what setup saved.
  const draft = usePermissionDraft(data.permissions, savePermissions);
  if (!draft.value) {
    return null;
  }
  return (
    <section className="mb-7">
      <h2 className={stepTitle}>What it can use</h2>
      <p className={stepText}>Changes apply to its next request.</p>
      <PermissionPanel
        value={draft.value}
        onChange={draft.change}
        temporary={Boolean(data.temporary)}
        accessExpiresAt={data.accessExpiresAt}
        requested={{ ...data.requestedPermissions, mcp: data.permissions.mcp }}
        shellChoice={false}
      />
      <SaveStatus status={draft.status} />
    </section>
  );
}

function SaveStatus({ status }: { status: AutosaveStatus }) {
  if (status.state === "idle") {
    return null;
  }
  const failed = status.state === "error";
  return (
    <Alert
      className="mt-3"
      role={failed ? "alert" : "status"}
      variant={failed ? "destructive" : "default"}
    >
      <AlertDescription>
        {status.state === "error"
          ? saveFailure(status.error)
          : progressCopy[status.state]}
      </AlertDescription>
    </Alert>
  );
}

const installTones = {
  terminal: {
    title: stepTitle,
    text: stepText,
    code: "font-mono text-[1.4em] tracking-[0.06em]",
    note: finePrint,
    open: { size: "lg", variant: "default", className: "" },
  },
  console: {
    title: "mb-1.5 font-sans text-[1rem] leading-[1.4] font-semibold",
    text: "text-muted-foreground mb-4 max-w-[76ch]",
    code: "text-foreground mt-1 block font-mono text-[1.4em] tracking-[0.06em]",
    note: "text-muted-foreground mb-4 text-[0.8125rem]",
    open: { size: "default", variant: "outline", className: "h-auto px-3.5" },
  },
} as const;

export function InstallCommand({
  command,
  windowsCommand,
  accountManagement = false,
  existingCommand,
  setupCode,
  phone = false,
  tone = "terminal",
}: {
  command: string;
  windowsCommand: string;
  accountManagement?: boolean;
  existingCommand?: string;
  setupCode?: string;
  /** Adds a note that setup has to run on the computer, not this phone. */
  phone?: boolean;
  /** The dashboard's enroll dialog shows the light console style. */
  tone?: CommandTone;
}) {
  const style = installTones[tone];
  return (
    <section className="mb-7">
      <h2 className={style.title}>
        {accountManagement ? "Add this machine" : "Finish on the machine"}
      </h2>
      <p className={style.text}>
        {accountManagement
          ? "Approve in the helper to add this machine to your account. Existing access stays the same."
          : "Review the request in the helper before you approve."}
      </p>
      {setupCode && (
        <>
          <Button asChild {...style.open}>
            <a href={`hither://connect?code=${setupCode}`}>Open in Hither</a>
          </Button>
          <p className={cn(style.text, "mt-3")}>
            Didn’t open? Enter this code in the helper instead.{" "}
            <strong className={style.code}>{setupCode}</strong>
          </p>
        </>
      )}
      <MacDownload />
      <p className={style.text}>
        Or install from a terminal. No admin rights needed.
      </p>
      <PlatformCommand
        command={command}
        windowsCommand={windowsCommand}
        tone={tone}
      >
        {(platform) => (
          <>
            <Collapsible>
              <CollapsibleTrigger className="group text-muted-foreground inline-flex items-center gap-2 py-1 text-sm">
                <ChevronDown className="size-4 group-data-[state=open]:rotate-180" />
                Where do I paste it?
              </CollapsibleTrigger>
              <CollapsibleContent
                forceMount
                className="data-[state=closed]:hidden"
              >
                <p className={style.note}>
                  {platform === "windows"
                    ? "Press the Windows key, type PowerShell, press Enter, then paste."
                    : "On a Mac, press Command + Space, type Terminal, press Return, then paste. On Linux, open your terminal app."}
                </p>
              </CollapsibleContent>
            </Collapsible>
            {existingCommand && platform === "unix" && (
              <Collapsible>
                <CollapsibleTrigger className="group text-muted-foreground inline-flex items-center gap-2 py-1 text-sm">
                  <ChevronDown className="size-4 group-data-[state=open]:rotate-180" />
                  The helper is already installed
                </CollapsibleTrigger>
                <CollapsibleContent
                  forceMount
                  className="data-[state=closed]:hidden"
                >
                  <p className={style.note}>
                    Run this instead, as the same computer user.
                  </p>
                  <CommandBlock
                    command={existingCommand}
                    label="Existing helper"
                    tone={tone}
                  />
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        )}
      </PlatformCommand>
      {phone && <PhoneHint />}
    </section>
  );
}

function PhoneHint() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-4 rounded-[12px] bg-[var(--accent-soft)] px-4 py-3.5 text-[0.875rem]">
      You’re on a phone. Open this page on the computer you want to connect.{" "}
      <Button
        type="button"
        size="lg"
        variant="outline"
        onClick={async () => {
          await navigator.clipboard.writeText(window.location.href);
          setCopied(true);
        }}
      >
        <LinkIcon size={14} /> {copied ? "Link copied" : "Copy this link"}
      </Button>
    </div>
  );
}

const waitingCopy: Partial<Record<ConnectionView["state"], string>> = {
  waiting_for_approval:
    "Waiting for your computer. The helper will show this agent’s name and ask you to confirm.",
  waiting_for_helper: "Approved. Starting the helper…",
  waiting_for_agent:
    "Approved. Waiting for the agent to pick up the connection…",
};

function stepFor(state: ConnectionView["state"]): Step {
  if (state === "waiting_for_approval") {
    return "setup";
  }
  if (state === "waiting_for_helper" || state === "waiting_for_agent") {
    return "connecting";
  }
  return "connected";
}

/** The live view of one connection, from setup through to stopping it. */
export function ConnectionPanel({
  data,
  stop,
  stopping,
  error,
  savePermissions,
  after,
}: {
  data: ConnectionView;
  stop: () => void;
  stopping: boolean;
  error?: string;
  savePermissions?: (value: Permissions) => Promise<Permissions>;
  after?: ReactNode;
}) {
  const [level, chooseLevel] = useChosenLevel(data.requestId, data.permissions);
  if (connectionEnded(data.state)) {
    return <Ended data={data} />;
  }
  const controls = (
    <ConnectionControls
      data={data}
      stop={stop}
      stopping={stopping}
      error={error}
    />
  );
  if (stepFor(data.state) === "connected") {
    return (
      <>
        <Connected data={data} />
        {after}
        <PermissionStep data={data} savePermissions={savePermissions} />
        {controls}
      </>
    );
  }
  // The level can change until the person runs setup on the computer.
  const choosable =
    data.state === "waiting_for_approval" && data.setupStep === "run_setup";
  return (
    <>
      <SetupHeader
        data={data}
        level={level ? levelTitles[level] : null}
        change={choosable && level ? () => chooseLevel(null) : undefined}
      />
      {choosable && !level ? (
        <AccessLevels
          requested={data.requestedPermissions}
          current={data.permissions}
          temporary={Boolean(data.temporary)}
          accessEnds={<AccessEnds data={data} />}
          save={async (chosen, value) => {
            let saved: Permissions | undefined;
            try {
              saved = await savePermissions?.(value);
            } catch (error_) {
              throw new Error(saveFailure(error_), { cause: error_ });
            }
            chooseLevel(saved ? { level: chosen, permissions: saved } : null);
          }}
          cancel={stop}
          cancelling={stopping}
          cancelError={error}
        />
      ) : (
        <>
          <SetupProgress data={data} />
          {controls}
        </>
      )}
    </>
  );
}

/** "Nov 22, 2026, 4:00 PM" or "you disconnect it". */
function AccessEnds({ data }: { data: ConnectionView }) {
  return data.accessExpiresAt ? (
    <>{formatTime(data.accessExpiresAt)}</>
  ) : (
    <>
      you disconnect <RequesterName name={data.agentName} />
    </>
  );
}

function SetupHeader({
  data,
  level,
  change,
}: {
  data: ConnectionView;
  level: string | null;
  change?: () => void;
}) {
  return (
    <header className="bg-card mt-6 mb-6 rounded-[16px] border p-6 max-sm:p-5">
      <p className="text-muted-foreground text-[0.8125rem]">Computer setup</p>
      <h1 className="font-heading mt-1 font-serif text-[1.875rem] leading-[1.2]">
        Connect <RequesterName name={data.agentName} /> to a computer
      </h1>
      <dl className="border-border mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 border-t pt-3.5 text-[0.875rem]">
        <dt className="text-muted-foreground">Agent</dt>
        <dd>
          <strong className="font-semibold">
            <RequesterName name={data.agentName} />
          </strong>
          <span className="text-muted-foreground">
            {" "}
            · name set by the agent
          </span>
        </dd>
        <dt className="text-muted-foreground">Access ends</dt>
        <dd className="font-semibold">
          {data.accessExpiresAt
            ? formatTime(data.accessExpiresAt)
            : "When you disconnect it"}
        </dd>
        {level && (
          <>
            <dt className="text-muted-foreground">Access</dt>
            <dd>
              <strong className="font-semibold">{level}</strong>
              {change && (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="ml-1.5 text-[0.875rem]"
                  onClick={change}
                >
                  Change
                </Button>
              )}
            </dd>
          </>
        )}
      </dl>
      <p className="text-muted-foreground mt-3.5 text-[0.84375rem]">
        Only approve a connection you just asked for.
      </p>
    </header>
  );
}

function Ended({ data }: { data: ConnectionView }) {
  return (
    <SetupMessage
      title={
        data.state === "revoked"
          ? "This connection is off."
          : "This connection ran out."
      }
      detail={
        <>
          <RequesterName name={data.agentName} /> can’t start new work on this
          computer. Ask it for a new link whenever you want to reconnect.
        </>
      }
    />
  );
}

function SetupProgress({ data }: { data: ConnectionView }) {
  const { phone } = useVisitor();
  return (
    <>
      {data.permissions.terminal !== "off" && (
        <p className="mb-5 text-[0.875rem]">
          Commands run under your user account until <AccessEnds data={data} />.
        </p>
      )}
      {data.installCommand && data.windowsInstallCommand && (
        <InstallCommand
          setupCode={data.setupCode}
          command={data.installCommand}
          windowsCommand={data.windowsInstallCommand}
          phone={phone}
        />
      )}
      {waitingCopy[data.state] && (
        <Alert className="mt-1 mb-7" role="status">
          <LoaderCircle className="animate-spin" aria-hidden="true" />
          <AlertDescription>
            {data.setupStep === "awaiting_local_approval"
              ? "Setup is running. Confirm on your computer."
              : waitingCopy[data.state]}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function ConnectionControls({
  data,
  stop,
  stopping,
  error,
}: {
  data: ConnectionView;
  stop: () => void;
  stopping: boolean;
  error?: string;
}) {
  const connected = stepFor(data.state) === "connected";
  return (
    <section className={setupCard}>
      {connected && (
        <dl className="mb-[18px] grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[0.875rem]">
          {data.deviceName && (
            <>
              <dt className="text-muted-foreground">Computer</dt>
              <dd>{data.deviceName}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Access ends</dt>
          <dd>
            {data.accessExpiresAt
              ? formatTime(data.accessExpiresAt)
              : "When you disconnect it"}
          </dd>
        </dl>
      )}
      <Button
        type="button"
        size="lg"
        variant={connected ? "destructive-outline" : "outline"}
        disabled={stopping}
        onClick={stop}
      >
        <StopLabel
          connected={connected}
          stopping={stopping}
          name={data.agentName}
        />
      </Button>
      {connected && (
        <p className="text-muted-foreground mt-3 mb-4 text-[0.8125rem]">
          Disconnecting stops new work straight away. A command that’s already
          running may still finish. Closing this page changes nothing.
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function StopLabel({
  connected,
  stopping,
  name,
}: {
  connected: boolean;
  stopping: boolean;
  name: string;
}) {
  if (stopping) {
    return connected ? "Disconnecting…" : "Cancelling…";
  }
  return connected ? (
    <>
      Disconnect <RequesterName name={name} />
    </>
  ) : (
    "Cancel request"
  );
}

function Connected({ data }: { data: ConnectionView }) {
  const offline = data.state === "offline";
  return (
    <header className={askCard}>
      <span
        className="bg-success text-paper relative mb-4.5 grid size-14 place-items-center rounded-full"
        aria-hidden="true"
      >
        <Check size={28} />
      </span>
      <h1 className={askTitle}>
        {offline ? (
          <>
            Connected, but the computer is <b className={askName}>away</b>.
          </>
        ) : (
          <>
            <b className={askName}>
              <RequesterName name={data.agentName} />
            </b>{" "}
            is connected.
          </>
        )}
      </h1>
      <p className={askText}>
        {offline
          ? "Wake it or check its internet. The helper reconnects by itself, and work your agent queued will run when it’s back."
          : "Go back to your agent and ask for something. This page can be closed."}
      </p>
    </header>
  );
}

function formatTime(at: number) {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
