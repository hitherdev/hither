import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import type { Permissions } from "../../src/shared/permissions";
import {
  capabilities,
  elapsed,
  relativeTime,
  sqlTime,
} from "../lib/console-view";
import { cn } from "../lib/utils";
import { Avatar, AvatarFallback } from "./ui/avatar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Skeleton } from "./ui/skeleton";

/** Setup pages show commands as a dark terminal; the dashboard keeps them light. */
export type CommandTone = "terminal" | "console";
const commandTones = {
  terminal: {
    frame: "rounded-[12px] bg-[#20241d] text-[#ece6d4]",
    head: "pt-1.5 pr-2 pl-3.5 text-[0.75rem] text-[#a6a493]",
    pre: "px-3.5 pt-2.5 pb-3.5 text-[0.8125rem] leading-[1.65]",
    code: "",
  },
  console: {
    frame: "bg-secondary rounded-[6px]",
    head: "text-muted-foreground py-1 pr-2.5 pl-3.5 text-[0.625rem]",
    pre: "text-foreground p-4 text-[0.6875rem] leading-[1.65]",
    code: "text-[0.75rem] leading-[1.65]",
  },
};

export function CommandBlock({
  command,
  label = "Command",
  tone = "console",
}: {
  command: string;
  label?: string;
  tone?: CommandTone;
}) {
  const style = commandTones[tone];
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setError("");
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      setError("Copy unavailable. Select and copy the text below.");
    }
  }
  return (
    <div className={cn("my-[18px] overflow-hidden border", style.frame)}>
      <div
        className={cn("flex items-center justify-between border-b", style.head)}
      >
        <span>{label}</span>
        <Button
          variant="ghost"
          size="sm"
          className={
            tone === "terminal"
              ? "text-[0.875rem] leading-5 text-[#ece6d4] hover:bg-[#ece6d4]/10 hover:text-[#ece6d4]"
              : undefined
          }
          onClick={copy}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre
        className={cn(
          "m-0 leading-[1.65] wrap-anywhere whitespace-pre-wrap",
          style.pre
        )}
      >
        <code className={style.code}>{command}</code>
      </pre>
      {error && (
        <p role="status" className="px-4 pb-3 text-[0.75rem]">
          {error}
        </p>
      )}
    </div>
  );
}
export function ConsoleLoading() {
  return (
    <div role="status">
      <span className="sr-only">Loading your connections…</span>
      <div
        className="narrow:grid-cols-1 grid grid-cols-2 gap-4.5"
        aria-hidden="true"
      >
        {["computers", "agents"].map((card) => (
          <Card key={card} className="min-w-0 gap-3 py-4">
            <CardHeader className="flex items-center justify-between px-5">
              <Skeleton className="h-6 w-24" />
              <Skeleton className="h-8 w-20" />
            </CardHeader>
            <CardContent className="grid gap-4 px-5">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-3">
                  <Skeleton className="size-6 shrink-0" />
                  <Skeleton className="h-4 min-w-0 flex-1" />
                  <Skeleton className="h-5 w-16 shrink-0" />
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
function statusDetail(
  online: boolean,
  lastSeen: string | null,
  connectedAt: number | null,
  now: number | undefined
) {
  if (!now) {
    return "";
  }
  if (online) {
    return connectedAt ? elapsed(connectedAt, now) : "";
  }
  const seenAt = sqlTime(lastSeen);
  return seenAt ? `seen ${relativeTime(seenAt, now)}` : "";
}

function StatusDetail({
  detail,
  live,
  stacked,
}: {
  detail: string;
  live: boolean;
  stacked: boolean;
}) {
  return (
    <small
      className={cn("min-w-0 text-xs tabular-nums", stacked && "basis-full")}
    >
      {!stacked && <span aria-hidden="true">· </span>}
      {live && <span className="sr-only">connected for </span>}
      {detail}
    </small>
  );
}

export function DeviceStatus({
  online,
  lastSeen = null,
  connectedAt = null,
  now,
  stacked = false,
}: {
  online: boolean;
  lastSeen?: string | null;
  /** When the helper connected; an online badge then counts up from it. */
  connectedAt?: number | null;
  now?: number;
  /** Put the detail on its own line, as in the computers table. */
  stacked?: boolean;
}) {
  const detail = statusDetail(online, lastSeen, connectedAt, now);
  const live = online && detail !== "";
  return (
    <Badge
      variant="secondary"
      data-online={online}
      title={live ? `Connected for ${detail}` : undefined}
      className="text-muted-foreground max-w-full flex-wrap justify-start gap-x-2 gap-y-0 whitespace-normal data-[online=true]:text-[var(--live)]"
    >
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full bg-current",
            live && "motion-safe:animate-pulse"
          )}
        />
        {online ? "Online" : "Offline"}
      </span>
      {detail && <StatusDetail detail={detail} live={live} stacked={stacked} />}
    </Badge>
  );
}

/** All five permission rows as icons; rows that are off stay visible, dimmed. */
export function CapabilityIcons({
  permissions,
  className,
}: {
  permissions: Permissions | null;
  className?: string;
}) {
  const list = capabilities(permissions);
  const summary = list
    .map((c) => `${c.label} ${c.on ? "on" : "off"}`)
    .join(", ");
  return (
    <span
      className={cn("inline-flex shrink-0 gap-[3px]", className)}
      role="img"
      aria-label={summary}
    >
      {list.map(({ id, label, icon: Icon, on }) => (
        <span
          key={id}
          className={cn(
            "grid size-[22px] place-items-center rounded-[6px] border",
            on
              ? "text-primary border-transparent bg-[var(--accent-soft)]"
              : "text-muted-foreground border-dashed opacity-55"
          )}
          title={`${label}: ${on ? "on" : "off"}`}
        >
          <Icon size={14} aria-hidden="true" />
        </span>
      ))}
    </span>
  );
}

const avatarTones = ["blue", "green", "marigold", "clay", "ink"];
export function AgentAvatar({
  name,
  size = "md",
}: {
  name: string;
  size?: "sm" | "md" | "lg";
}) {
  let hash = 0;
  for (const ch of name) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  }
  return (
    <Avatar
      size={size === "md" ? "default" : size}
      data-tone={avatarTones[hash % avatarTones.length]}
      className="rounded-[9px] data-[size=lg]:size-[52px] data-[size=lg]:rounded-lg data-[size=sm]:size-[22px] data-[size=sm]:rounded-sm"
      aria-hidden="true"
    >
      <AvatarFallback className="rounded-none bg-[var(--tone)] font-semibold text-[var(--tone-ink)] group-data-[size=lg]/avatar:font-[family-name:var(--serif)] group-data-[size=lg]/avatar:text-[1.375rem] group-data-[size=lg]/avatar:font-normal">
        {(name.trim()[0] ?? "?").toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

/** A centred card for a page with nothing to list yet. */
export function EmptyState({
  art,
  title,
  children,
}: {
  art: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="mb-[18px] flex flex-col items-center gap-0 px-6 py-[50px] text-center">
      {art}
      <CardTitle
        asChild
        className="font-heading mb-1.5 font-serif text-[1.3125rem] leading-[1.35]"
      >
        <h2>{title}</h2>
      </CardTitle>
      {children}
    </Card>
  );
}

/** Dashboard page headings: a serif title with an optional muted lede. */
export const consoleTitle =
  "mb-2 text-[1.75rem] leading-[1.25] max-md:text-[1.5rem]";
export const consoleText = "text-muted-foreground mb-4 max-w-[76ch]";

export function PageTitle({
  title,
  detail,
  className,
  children,
}: {
  title: string;
  detail?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mb-6 flex items-start justify-between gap-6 max-md:flex-wrap max-md:gap-3.5",
        className
      )}
    >
      <div>
        <h1 className={consoleTitle}>{title}</h1>
        {detail && (
          <p className="text-muted-foreground max-w-[76ch] text-[0.8125rem]">
            {detail}
          </p>
        )}
      </div>
      {children !== undefined && (
        <div className="flex shrink-0 gap-2.5">{children}</div>
      )}
    </div>
  );
}

const timelineDots: Record<string, string> = {
  completed: "bg-success",
  failed: "bg-destructive",
  outcome_unknown: "bg-destructive",
  running: "bg-marigold",
  queued: "bg-marigold",
};

/** One call on the activity timeline: a status dot on a vertical rule. */
export function TimelineItem({
  status,
  className,
  children,
}: {
  status: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <li
      data-status={status}
      className={cn(
        "before:border-border relative grid items-center gap-3 rounded-md py-2 text-sm before:absolute before:inset-y-0 before:left-1.5 before:border-l first:before:top-1/2 last:before:bottom-1/2",
        className
      )}
    >
      <span
        className={cn(
          "relative ml-0.5 size-[9px] rounded-full shadow-[0_0_0_3px_var(--card)]",
          timelineDots[status] ?? "bg-muted-foreground"
        )}
        aria-hidden="true"
      />
      {children}
    </li>
  );
}

/** Current time for relative labels, refreshed every 30 seconds. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Drives the 30-second clock tick for relative timestamps.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}
