import { useHydrated } from "@tanstack/react-router";
import { Activity } from "lucide-react";

import type { ConsoleData } from "../lib/console-client";
import {
  describeOperation,
  deviceName,
  localDateTime,
  relativeTime,
} from "../lib/console-view";
import { EmptyState, PageTitle, TimelineItem, useNow } from "./console-common";
import { Badge } from "./ui/badge";
import { Card } from "./ui/card";

export function ConsoleActivity({ data }: { data: ConsoleData }) {
  const now = useNow();
  // Locale and time zone differ between the Worker and the browser, so the
  // full timestamp tooltip waits for hydration.
  const hydrated = useHydrated();
  return (
    <section>
      <PageTitle
        title="Activity"
        detail="What your agents did and whether it worked. File contents and command text are never shown here."
      />
      {data.activity.length === 0 ? (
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
            Each call an agent makes on a computer shows up here.
          </p>
        </EmptyState>
      ) : (
        <Card className="mb-[18px] gap-0 px-3 py-2 sm:px-5">
          <ol>
            {data.activity.map((op) => {
              const { area, action } = describeOperation(op.operation);
              const at = Date.parse(op.started_at);
              return (
                <TimelineItem
                  key={op.id}
                  status={op.status}
                  className="grid-cols-[14px_minmax(0,1fr)_8.25rem_4.75rem] max-sm:grid-cols-[14px_minmax(0,1fr)_auto] max-sm:gap-x-2 max-sm:gap-y-1"
                >
                  <span className="block min-w-0 truncate">
                    <strong>{area}</strong> {action}
                    <span className="text-muted-foreground">
                      {" "}
                      · {deviceName(data, op.device_id)}
                    </span>
                  </span>
                  <Badge
                    variant="secondary"
                    data-status={op.status}
                    className="text-muted-foreground data-[status=failed]:text-destructive data-[status=outcome_unknown]:text-destructive rounded-sm data-[status=completed]:bg-[color-mix(in_srgb,var(--ok)_12%,var(--card))] data-[status=completed]:text-[var(--ok)] data-[status=failed]:bg-[color-mix(in_srgb,var(--danger)_10%,var(--card))] data-[status=outcome_unknown]:bg-[color-mix(in_srgb,var(--danger)_10%,var(--card))] max-sm:col-start-2 max-sm:row-start-2"
                  >
                    {op.status.replaceAll("_", " ")}
                  </Badge>
                  <time
                    className="text-muted-foreground text-[0.75rem] whitespace-nowrap max-sm:col-start-3 max-sm:row-start-1"
                    dateTime={op.started_at}
                    title={hydrated ? localDateTime(at) : undefined}
                  >
                    {relativeTime(at, now)}
                  </time>
                </TimelineItem>
              );
            })}
          </ol>
        </Card>
      )}
    </section>
  );
}
