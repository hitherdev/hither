import {
  AppWindow,
  BadgeQuestionMark,
  Bot,
  Check,
  Clock,
  LoaderCircle,
  ShieldCheck,
  SquareTerminal,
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
import { AppLogo, appCatalog } from "./ai-picker";
import { Dither } from "./brand";
import { InstallHelper } from "./install-helper";
import { PermissionPanel } from "./permission-panel";
import { RequesterName } from "./requester-name";
import {
  SiteHeader,
  SiteNavLink,
  setupCard,
  sitePage,
  stepText,
  stepTitle,
} from "./site-chrome";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";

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
          wide ? "max-w-[1080px]" : "max-w-[920px]"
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

const waitingCopy: Partial<Record<ConnectionView["state"], string>> = {
  waiting_for_helper: "Approved. Starting Hither…",
  waiting_for_agent: "Approved. Waiting for the agent…",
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
  return (
    <PendingSetup
      data={data}
      level={level}
      chooseLevel={chooseLevel}
      savePermissions={savePermissions}
      stop={stop}
      stopping={stopping}
      error={error}
      controls={controls}
    />
  );
}

/** Who is asking on one side, the current step on the other. */
function PendingSetup({
  data,
  level,
  chooseLevel,
  savePermissions,
  stop,
  stopping,
  error,
  controls,
}: Omit<Parameters<typeof ConnectionPanel>[0], "after"> & {
  level: ReturnType<typeof useChosenLevel>[0];
  chooseLevel: ReturnType<typeof useChosenLevel>[1];
  controls: ReactNode;
}) {
  // The level can change until the person runs setup on the computer.
  const choosable =
    data.state === "waiting_for_approval" && data.setupStep === "run_setup";
  return (
    <div className="bg-card mt-6 mb-7 grid overflow-hidden rounded-[16px] border md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <SetupSummary
        data={data}
        level={level ? levelTitles[level] : null}
        change={choosable && level ? () => chooseLevel(null) : undefined}
      >
        {!(choosable && !level) && controls}
      </SetupSummary>
      <div className="min-w-0 border-t p-7 max-sm:p-5 md:border-t-0 md:border-l">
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
          <SetupProgress data={data} />
        )}
      </div>
    </div>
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

/** Only a likeness: the agent chose its own name, which the page says. */
function AgentLogo({ name }: { name: string }) {
  const known = appCatalog.find(
    ({ app }) => app.toLowerCase() === name.trim().toLowerCase()
  );
  return known ? (
    <AppLogo icon={known.icon} className="size-11" />
  ) : (
    <Bot className="text-primary size-11" aria-hidden="true" />
  );
}

/** Who is asking and what they get, beside the step being taken. */
function SetupSummary({
  data,
  level,
  change,
  children,
}: {
  data: ConnectionView;
  level: string | null;
  change?: () => void;
  children: ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-col p-7 max-sm:p-5">
      <AgentLogo name={data.agentName} />
      <h1 className="font-heading mt-4 font-serif text-[1.75rem] leading-[1.2] wrap-anywhere">
        Connect <RequesterName name={data.agentName} />
      </h1>
      <ul className="mt-5 mb-6 grid gap-3.5 text-[0.9375rem]">
        {level && (
          <SummaryRow icon={<ShieldCheck />}>
            {level}
            {change && (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="ml-2 text-[0.875rem]"
                onClick={change}
              >
                Change
              </Button>
            )}
          </SummaryRow>
        )}
        {level && data.permissions.terminal !== "off" && (
          <SummaryRow icon={<SquareTerminal />}>
            Commands run as your user
          </SummaryRow>
        )}
        <SummaryRow icon={<Clock />}>
          Until <AccessEnds data={data} />
        </SummaryRow>
        <SummaryRow icon={<BadgeQuestionMark />}>
          Name unverified. Continue only if you asked for this
        </SummaryRow>
      </ul>
      {children}
    </header>
  );
}

function SummaryRow({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3 leading-snug">
      <span
        className="text-muted-foreground flex-none [&>svg]:size-5"
        aria-hidden="true"
      >
        {icon}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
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
  // A closed approval window leaves the request waiting, so setup can reopen.
  const [again, setAgain] = useState(false);
  const opened = data.setupStep === "awaiting_local_approval";
  if (data.state !== "waiting_for_approval") {
    return (
      <Waiting
        icon={<LoaderCircle className="animate-spin" />}
        title={waitingCopy[data.state]}
      />
    );
  }
  if (opened && !again) {
    return (
      <Waiting icon={<AppWindow />} title="Approve in the Hither window">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setAgain(true);
          }}
        >
          I don’t see it
        </Button>
      </Waiting>
    );
  }
  return <FinishSetup data={data} />;
}

function Waiting({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="grid h-full content-center justify-items-center gap-4 py-8 text-center">
      <span className="text-primary [&>svg]:size-11" aria-hidden="true">
        {icon}
      </span>
      <p className="font-heading font-serif text-[1.5rem]" role="status">
        {title}
      </p>
      {children}
    </div>
  );
}

function FinishSetup({ data }: { data: ConnectionView }) {
  const { phone } = useVisitor();
  return (
    <section>
      <h2 className={stepTitle}>Finish on your computer</h2>
      {data.installCommand && data.windowsInstallCommand && data.setupCode && (
        <div className="mt-4">
          <InstallHelper
            tone="terminal"
            setupCode={data.setupCode}
            command={data.installCommand}
            windowsCommand={data.windowsInstallCommand}
            phone={phone}
          />
        </div>
      )}
    </section>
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
    <section className={connected ? setupCard : "mt-auto"}>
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
        size={connected ? "lg" : "default"}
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
