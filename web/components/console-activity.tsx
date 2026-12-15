import { useHydrated } from "@tanstack/react-router";
import { Activity, ChevronDown, RefreshCw } from "lucide-react";
import { createContext, useContext, useState } from "react";

import type { ActivityEntry, ConsoleData } from "../lib/console-client";
import {
  agentName,
  describeOperation,
  deviceName,
  duration,
  entryKey,
  groupActivity,
  localDateTime,
  relativeTime,
} from "../lib/console-view";
import { cn } from "../lib/utils";
import { EmptyState, PageTitle, TimelineItem, useNow } from "./console-common";
import { RequesterName } from "./requester-name";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Label } from "./ui/label";
import { Skeleton } from "./ui/skeleton";
import { Switch } from "./ui/switch";

/** History as the panes receive it, loaded a page at a time. */
export interface ActivityFeed {
  /** Undefined until the first page arrives. */
  entries: ActivityEntry[] | undefined;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  retry: () => void;
}

const ActivityTime = createContext(0);

const rowGrid =
  "grid-cols-[14px_minmax(0,1fr)_8.25rem_4.75rem] max-sm:grid-cols-[14px_minmax(0,1fr)_auto] max-sm:gap-x-2 max-sm:gap-y-1";

export function ConsoleActivity({
  data,
  feed,
}: {
  data: ConsoleData;
  feed: ActivityFeed;
}) {
  const [detailed, setDetailed] = useState(false);
  const now = useNow();
  return (
    <section>
      <PageTitle
        title="Activity"
        detail="See which agent used each machine and whether the call succeeded. Paths, file contents and commands stay private."
      >
        <div className="flex items-center gap-2">
          <Switch
            id="activity-detailed"
            checked={detailed}
            onCheckedChange={setDetailed}
          />
          <Label htmlFor="activity-detailed">Detailed</Label>
        </div>
      </PageTitle>
      <ActivityTime value={now}>
        <ActivityBody data={data} feed={feed} detailed={detailed} />
      </ActivityTime>
    </section>
  );
}

function ActivityBody({
  data,
  feed,
  detailed,
}: {
  data: ConsoleData;
  feed: ActivityFeed;
  detailed: boolean;
}) {
  if (feed.error && !feed.entries) {
    return <FeedError feed={feed} />;
  }
  if (!feed.entries) {
    return (
      <Card className="mb-[18px] gap-3 px-5 py-4" role="status">
        <span className="sr-only">Loading activity…</span>
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-5 w-full" aria-hidden="true" />
        ))}
      </Card>
    );
  }
  if (feed.entries.length === 0) {
    return (
      <EmptyState
        art={
          <Activity
            size={28}
            className="text-muted-foreground mb-4"
            aria-hidden="true"
          />
        }
        title="Nothing yet"
      >
        <p className="text-muted-foreground max-w-[490px]">
          Recorded calls will appear here when an agent uses a machine.
        </p>
      </EmptyState>
    );
  }
  return (
    <>
      <Card className="mb-[18px] gap-0 px-3 py-2 sm:px-5">
        <ol aria-label={detailed ? "Every call" : "Activity summary"}>
          {detailed
            ? feed.entries.map((entry) => (
                <DetailedItem key={entryKey(entry)} data={data} entry={entry} />
              ))
            : groupActivity(feed.entries).map((row) =>
                row.kind === "single" ? (
                  <SummaryItem key={row.key} data={data} entry={row.entry} />
                ) : (
                  <GroupItem key={row.key} data={data} entries={row.entries} />
                )
              )}
        </ol>
      </Card>
      {feed.error && <FeedError feed={feed} />}
      {feed.hasMore && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={feed.loadingMore}
            onClick={feed.loadMore}
          >
            {feed.loadingMore ? "Loading…" : "Load older"}
          </Button>
        </div>
      )}
    </>
  );
}

function FeedError({ feed }: { feed: ActivityFeed }) {
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{feed.error}</span>
        <Button variant="outline" size="sm" onClick={feed.retry}>
          <RefreshCw />
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** "Files read · MacBook · Claude", the part every row shares. */
export function ActivityLabel({
  data,
  entry,
  count,
}: {
  data: ConsoleData;
  entry: ActivityEntry;
  count?: number;
}) {
  const { area, action } = describeOperation(entry.operation);
  return (
    <span className="block min-w-0 truncate">
      <strong>{area}</strong> {action}
      {count !== undefined && (
        <span className="text-muted-foreground"> ×{count}</span>
      )}
      <span className="text-muted-foreground">
        {" "}
        · {deviceName(data, entry.device_id)} ·{" "}
        <RequesterName name={agentName(data, entry.agent_id) ?? "An agent"} />
      </span>
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant="secondary"
      data-status={status}
      className="text-muted-foreground data-[status=failed]:text-destructive data-[status=outcome_unknown]:text-destructive rounded-sm data-[status=completed]:bg-[color-mix(in_srgb,var(--ok)_12%,var(--card))] data-[status=completed]:text-[var(--ok)] data-[status=failed]:bg-[color-mix(in_srgb,var(--danger)_10%,var(--card))] data-[status=outcome_unknown]:bg-[color-mix(in_srgb,var(--danger)_10%,var(--card))] max-sm:col-start-2 max-sm:row-start-2"
    >
      {status.replaceAll("_", " ")}
    </Badge>
  );
}

function When({ at, iso }: { at: number; iso: string }) {
  const now = useContext(ActivityTime);
  // Locale and time zone differ between the Worker and the browser, so the
  // full timestamp tooltip waits for hydration.
  const hydrated = useHydrated();
  return (
    <time
      className="text-muted-foreground text-[0.75rem] whitespace-nowrap max-sm:col-start-3 max-sm:row-start-1"
      dateTime={iso}
      title={hydrated ? localDateTime(at) : undefined}
    >
      {relativeTime(at, now)}
    </time>
  );
}

function SummaryItem({
  data,
  entry,
  className,
}: {
  data: ConsoleData;
  entry: ActivityEntry;
  className?: string;
}) {
  return (
    <TimelineItem status={entry.status} className={cn(rowGrid, className)}>
      <ActivityLabel data={data} entry={entry} />
      <StatusBadge status={entry.status} />
      <When at={Date.parse(entry.started_at)} iso={entry.started_at} />
    </TimelineItem>
  );
}

/** Folded look-only calls; opening it lists each one. */
function GroupItem({
  data,
  entries,
}: {
  data: ConsoleData;
  entries: ActivityEntry[];
}) {
  const [open, setOpen] = useState(false);
  const [newest] = entries;
  if (!newest) {
    return null;
  }
  return (
    <>
      <TimelineItem status="completed" className={rowGrid}>
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 items-center gap-1 text-left"
          onClick={() => {
            setOpen(!open);
          }}
        >
          <ActivityLabel data={data} entry={newest} count={entries.length} />
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={cn(
              "text-muted-foreground shrink-0 transition-transform",
              open && "rotate-180"
            )}
          />
          <span className="sr-only">
            {open ? "Hide" : "Show"} {entries.length} calls
          </span>
        </button>
        <StatusBadge status="completed" />
        <When at={Date.parse(newest.started_at)} iso={newest.started_at} />
      </TimelineItem>
      {open &&
        entries.map((entry) => (
          <SummaryItem
            key={entryKey(entry)}
            data={data}
            entry={entry}
            className="pl-6 text-[0.8125rem]"
          />
        ))}
    </>
  );
}

/** Every call on its own: exact time, how long it took, and its request ID. */
function DetailedItem({
  data,
  entry,
}: {
  data: ConsoleData;
  entry: ActivityEntry;
}) {
  const hydrated = useHydrated();
  const at = Date.parse(entry.started_at);
  const took = duration(entry);
  return (
    <TimelineItem status={entry.status} className={rowGrid}>
      <span className="block min-w-0">
        <ActivityLabel data={data} entry={entry} />
        <small className="text-muted-foreground block truncate text-[0.75rem]">
          {hydrated ? localDateTime(at) : entry.started_at}
          {took && ` · took ${took}`}
          {entry.jobId && " · ran as a job"}
          {" · request "}
          <code className="font-mono select-all">{entry.id}</code>
        </small>
      </span>
      <StatusBadge status={entry.status} />
      <When at={at} iso={entry.started_at} />
    </TimelineItem>
  );
}
