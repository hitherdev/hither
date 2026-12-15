import { ArrowRight, BookOpen, Monitor } from "lucide-react";
import type { ReactNode } from "react";

import type { ConsoleData } from "../lib/console-client";
import {
  grantsForAgent,
  grantsForDevice,
  greeting,
  groupActivity,
  liveGrants,
  relativeTime,
} from "../lib/console-view";
import { Dither } from "./brand";
import { ActivityLabel } from "./console-activity";
import type { ActivityFeed } from "./console-activity";
import {
  AgentAvatar,
  DeviceStatus,
  TimelineItem,
  consoleText,
  useNow,
} from "./console-common";
import type { Navigation } from "./device-console";
import { EnrollComputer } from "./enroll-computer";
import { RequesterName } from "./requester-name";
import { Button } from "./ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "./ui/card";
import { Item } from "./ui/item";

const shown = 4;
const cardTitle = "font-serif text-[1.3125rem] leading-[1.35] font-heading";

export function ConsoleHome({
  data,
  feed,
  firstName,
  changePane,
}: Navigation & { data: ConsoleData; feed: ActivityFeed; firstName: string }) {
  const now = useNow();
  const agents = data.agents.filter((a) => !a.revoked_at);
  return (
    <section>
      <header className="mb-6.5">
        <h1 className="mb-2 text-[2.5rem] leading-[1.1] max-md:text-[1.875rem]">
          {greeting(new Date(now).getHours())}
          {firstName && `, ${firstName}`}
        </h1>
        <p className="text-muted-foreground max-w-[76ch] text-[0.9375rem]">
          {statusLine(data)}
        </p>
        <Dither
          art="hero-meadow"
          className="mt-6 h-37.5 overflow-hidden rounded-[14px] bg-[var(--art-bg)] max-md:h-27.5"
        />
      </header>
      {data.devices.length === 0 ? (
        <FirstRun data={data} openGuide={() => changePane("guide")} />
      ) : (
        <div className="narrow:grid-cols-1 grid grid-cols-2 gap-4.5">
          <HomeCard title="Computers" openAll={() => changePane("devices")}>
            <ul className="divide-y">
              {data.devices.slice(0, shown).map((d) => (
                <li key={d.id}>
                  <HomeRow onClick={() => changePane("devices", d.id)}>
                    <Monitor
                      size={17}
                      className="justify-self-center text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span className="block min-w-0 truncate">{d.name}</span>
                    <small className="text-muted-foreground text-[0.8125rem]">
                      {plural(grantsForDevice(data, d.id).length, "agent")}
                    </small>
                    <DeviceStatus online={d.online} />
                  </HomeRow>
                </li>
              ))}
            </ul>
            <More count={data.devices.length} noun="computer" />
          </HomeCard>
          <HomeCard title="Agents" openAll={() => changePane("agents")}>
            {agents.length === 0 ? (
              <p className="text-muted-foreground mx-5 mt-1 mb-3.5 max-w-[76ch] text-[0.8125rem]">
                No agents yet. Connect one from your AI app's MCP settings.
              </p>
            ) : (
              <ul className="divide-y">
                {agents.slice(0, shown).map((a) => (
                  <li key={a.id}>
                    <HomeRow onClick={() => changePane("agents", a.id)}>
                      <AgentAvatar name={a.name} size="sm" />
                      <span className="block min-w-0 truncate">
                        <RequesterName name={a.name} />
                      </span>
                      <small className="text-muted-foreground text-[0.8125rem]">
                        {plural(grantsForAgent(data, a.id).length, "computer")}
                      </small>
                      <small className="text-muted-foreground text-[0.8125rem] max-[560px]:hidden">
                        {a.last_seen_at
                          ? `Active ${relativeTime(a.last_seen_at, now)}`
                          : "Not used yet"}
                      </small>
                    </HomeRow>
                  </li>
                ))}
              </ul>
            )}
            <More count={agents.length} noun="agent" />
          </HomeCard>
        </div>
      )}
      <RecentActivity
        data={data}
        feed={feed}
        now={now}
        openAll={() => changePane("activity")}
      />
    </section>
  );
}

function HomeCard({
  title,
  openAll,
  children,
}: {
  title: string;
  openAll: () => void;
  children: ReactNode;
}) {
  return (
    <Card asChild className="min-w-0 gap-0 overflow-hidden py-0">
      <article>
        <CardHeader className="items-center pt-3.5 pr-3 pb-1.5 pl-5">
          <CardTitle asChild className={cardTitle}>
            <h2>{title}</h2>
          </CardTitle>
          <CardAction>
            <Button variant="ghost" size="sm" onClick={openAll}>
              View all
              <ArrowRight />
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">{children}</CardContent>
      </article>
    </Card>
  );
}

function HomeRow({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Item
      asChild
      className="hover:bg-muted grid w-full grid-cols-[22px_minmax(2rem,1fr)_5rem_minmax(0,7.5rem)] gap-3 rounded-none border-0 px-5 py-2.5 text-left focus-visible:ring-inset has-[>[data-slot=badge]]:grid-cols-[22px_minmax(0,1fr)_3.5rem_4.5rem] max-[560px]:grid-cols-[22px_minmax(0,1fr)_auto] max-[560px]:px-3"
    >
      <button type="button" onClick={onClick}>
        {children}
      </button>
    </Item>
  );
}

function statusLine(data: ConsoleData) {
  const online = data.devices.filter((d) => d.online).length;
  const connected = liveGrants(data).filter(
    (g) => g.status === "active"
  ).length;
  if (data.devices.length === 0) {
    return "Add a computer, then your AI can use it from anywhere.";
  }
  return `${online} of ${plural(data.devices.length, "computer")} online · ${plural(connected, "agent connection")}`;
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function More({ count, noun }: { count: number; noun: string }) {
  if (count <= shown) {
    return null;
  }
  return (
    <p className="text-muted-foreground max-w-[76ch] px-5 pt-2.5 pb-3.5 text-[0.8125rem]">
      + {plural(count - shown, `more ${noun}`)}
    </p>
  );
}

function FirstRun({
  data,
  openGuide,
}: {
  data: ConsoleData;
  openGuide: () => void;
}) {
  return (
    <Card
      asChild
      className="mb-[18px] grid min-w-0 grid-cols-[140px_minmax(0,1fr)] items-center gap-6 p-7 max-md:grid-cols-1"
    >
      <article>
        <Dither art="empty-dandelion" fit="contain" className="h-[150px]" />
        <CardContent className="px-0">
          <CardTitle
            asChild
            className="font-heading mb-1.5 font-serif text-[1.5625rem]"
          >
            <h2>Add your first computer</h2>
          </CardTitle>
          <p className={consoleText}>
            Run one command on the computer, approve it there, and choose what
            your AI can use.
          </p>
          <div className="flex flex-wrap gap-2.5">
            <EnrollComputer data={data} />
            <Button variant="outline" onClick={openGuide}>
              <BookOpen />
              How it works
            </Button>
          </div>
        </CardContent>
      </article>
    </Card>
  );
}

function RecentActivity({
  data,
  feed,
  now,
  openAll,
}: {
  data: ConsoleData;
  feed: ActivityFeed;
  now: number;
  openAll: () => void;
}) {
  const rows = groupActivity(feed.entries ?? []).slice(0, 6);
  if (rows.length === 0) {
    return null;
  }
  return (
    <article className="mt-7">
      <header className="flex items-center justify-between gap-3 pt-3.5 pr-3 pb-1.5">
        <h2 className="font-heading font-serif text-[1.3125rem] leading-[1.35]">
          Recent activity
        </h2>
        <Button variant="ghost" size="sm" onClick={openAll}>
          See all
          <ArrowRight />
        </Button>
      </header>
      <Card className="gap-0 px-3 py-2 sm:px-5">
        <ol>
          {rows.map((row) => {
            const entry = row.kind === "single" ? row.entry : row.entries[0]!;
            return (
              <TimelineItem
                key={row.key}
                status={entry.status}
                className="grid-cols-[14px_minmax(0,1fr)_auto]"
              >
                <ActivityLabel
                  data={data}
                  entry={entry}
                  count={row.kind === "group" ? row.entries.length : undefined}
                />
                <small className="text-muted-foreground text-[0.75rem] whitespace-nowrap">
                  {relativeTime(Date.parse(entry.started_at), now)}
                </small>
              </TimelineItem>
            );
          })}
        </ol>
      </Card>
    </article>
  );
}
