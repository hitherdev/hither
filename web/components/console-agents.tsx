import { ArrowLeft, Bell, Bot, Monitor, Unplug } from "lucide-react";

import type {
  AgentWebhookHost,
  ConsoleData,
  Grant,
} from "../lib/console-client";
import {
  capabilities,
  grantLabel,
  grantsForAgent,
  relativeTime,
} from "../lib/console-view";
import { cn } from "../lib/utils";
import {
  AgentAvatar,
  DeviceStatus,
  EmptyState,
  PageTitle,
  consoleTitle,
  useNow,
} from "./console-common";
import type { Actions, Navigation } from "./device-console";
import { PermissionEditor } from "./permission-controls";
import { RequesterName } from "./requester-name";
import { Button } from "./ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "./ui/card";
import { Separator } from "./ui/separator";

interface AgentEntry {
  id: string;
  name: string;
  client: string | null;
  lastSeen: number | null;
  /** False for another person's or an anonymous agent on your computer. */
  inAccount: boolean;
  webhooks: AgentWebhookHost[];
}

/** Account agents, then agents from elsewhere that use a computer you manage. */
function agentEntries(data: ConsoleData): AgentEntry[] {
  const entries: AgentEntry[] = data.agents
    .filter((a) => !a.revoked_at)
    .map((a) => ({
      id: a.id,
      name: a.name,
      client: a.client_name,
      lastSeen: a.last_seen_at,
      inAccount: true,
      webhooks: a.webhooks,
    }));
  for (const g of data.grants) {
    if (
      g.agent_id &&
      g.status !== "ended" &&
      !entries.some((e) => e.id === g.agent_id)
    ) {
      entries.push({
        id: g.agent_id,
        name: g.agent_name,
        client: null,
        lastSeen: null,
        inAccount: false,
        webhooks: [],
      });
    }
  }
  return entries;
}

export function ConsoleAgents({
  data,
  item,
  changePane,
  ...actions
}: Navigation & Actions & { data: ConsoleData }) {
  const now = useNow();
  const entries = agentEntries(data);
  if (entries.length === 0) {
    return (
      <section>
        <PageTitle
          title="Agents"
          detail="AI apps that can use your computers."
        />
        <EmptyState
          art={
            <Bot
              size={28}
              className="text-muted-foreground mb-4"
              aria-hidden="true"
            />
          }
          title="No agents yet"
        >
          <p className="text-muted-foreground max-w-[490px]">
            Pick your AI app on the home page to add Hither and sign in. It
            shows up here.
          </p>
          <div className="flex flex-wrap gap-2.5">
            <Button asChild>
              <a href="/">Connect an AI</a>
            </Button>
            <Button variant="outline" onClick={() => changePane("guide")}>
              Setup guide
            </Button>
          </div>
        </EmptyState>
      </section>
    );
  }
  const connection = data.grants.find((g) => g.id === item);
  const selected = entries.find((e) => e.id === (connection?.agent_id ?? item));
  return (
    <section className="narrow:grid-cols-1 grid grid-cols-[280px_minmax(0,1fr)] items-start gap-8">
      <div
        className={cn(
          "narrow:static not-narrow:max-h-[calc(100svh-48px)] not-narrow:overflow-y-auto sticky top-6 min-w-0",
          selected && "narrow:hidden"
        )}
      >
        <PageTitle title="Agents" className="mb-3.5" />
        <ul>
          {entries.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                aria-current={e.id === selected?.id ? "true" : undefined}
                className="hover:bg-secondary flex w-full items-center gap-3 rounded-[10px] px-2.5 py-[9px] text-left transition-colors duration-120 aria-[current=true]:bg-[var(--accent-soft)]"
                onClick={() => changePane("agents", e.id)}
              >
                <AgentAvatar name={e.name} />
                <span className="flex min-w-0 flex-col">
                  <strong className="block min-w-0 truncate font-semibold">
                    <RequesterName name={e.name} />
                  </strong>
                  <small className="text-muted-foreground block min-w-0 truncate text-[0.75rem]">
                    {connectionCount(grantsForAgent(data, e.id).length)}
                    {!e.inAccount && " · not in your account"}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className={cn(!selected && "narrow:hidden")}>
        {selected ? (
          <AgentDetail
            agent={selected}
            data={data}
            now={now}
            back={() => changePane("agents")}
            {...actions}
          />
        ) : (
          <div className="text-muted-foreground grid min-h-[260px] place-items-center gap-2.5 rounded-[12px] border border-dashed p-6 text-center">
            <Bot size={26} aria-hidden="true" />
            <p>Choose an agent to see what it can use on each computer.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function lastUsed(agent: AgentEntry, now: number) {
  if (agent.lastSeen) {
    return `Active ${relativeTime(agent.lastSeen, now)}`;
  }
  return agent.inAccount ? "Not used yet" : "Connected by someone else";
}

function connectionCount(count: number) {
  if (count === 0) {
    return "No computers";
  }
  return `${count} computer${count === 1 ? "" : "s"}`;
}

function AgentDetail({
  agent,
  data,
  now,
  back,
  act,
  busy,
}: Actions & {
  agent: AgentEntry;
  data: ConsoleData;
  now: number;
  back: () => void;
}) {
  const grants = grantsForAgent(data, agent.id);
  return (
    <div>
      <Button
        variant="ghost"
        size="sm"
        className="narrow:inline-flex mb-3.5 -ml-2.5 hidden"
        onClick={back}
      >
        <ArrowLeft />
        All agents
      </Button>
      <header className="mb-5.5 flex min-w-0 items-center gap-4 max-md:flex-wrap">
        <AgentAvatar name={agent.name} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className={cn(consoleTitle, "mb-1 block min-w-0 truncate")}>
            <RequesterName name={agent.name} />
          </h1>
          <p className="text-muted-foreground mb-4 max-w-[76ch] text-[0.8125rem]">
            {agent.client && agent.client !== agent.name && (
              <>
                <RequesterName name={agent.client} />
                {" · "}
              </>
            )}
            {lastUsed(agent, now)}
          </p>
        </div>
        {agent.inAccount && (
          <Button
            variant="destructive-outline"
            disabled={busy}
            onClick={async () =>
              await act("revoke-agent", { agentId: agent.id })
            }
          >
            <Unplug />
            Disconnect agent
          </Button>
        )}
      </header>
      {agent.inAccount && agent.client && (
        <Card asChild className="mb-[18px] p-[22px] text-[0.8125rem]">
          <section>
            <p className="text-muted-foreground mb-3 max-w-[76ch]">
              Connect this app to another of your machines: the next time it
              signs in to Hither, it shows the Connect screen with your machines
              instead of going straight back. Its current access stays as it is
              until you choose there.
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={async () =>
                await act("reconnect-agent", { agentId: agent.id })
              }
            >
              Choose machines at next sign-in
            </Button>
          </section>
        </Card>
      )}
      {agent.inAccount && agent.webhooks.length > 0 && (
        <WebhookHostsCard webhooks={agent.webhooks} now={now} />
      )}
      {grants.length === 0 && (
        <Card
          asChild
          className="text-muted-foreground mb-[18px] p-[22px] text-[0.8125rem]"
        >
          <p>
            This agent can't use any computer. Ask it for a setup link to
            connect one.
          </p>
        </Card>
      )}
      {grants.map((g) => (
        <ConnectionCard
          key={g.id}
          grant={g}
          data={data}
          now={now}
          act={act}
          busy={busy}
        />
      ))}
    </div>
  );
}

function ConnectionCard({
  grant,
  data,
  now,
  act,
  busy,
}: Actions & { grant: Grant; data: ConsoleData; now: number }) {
  const device = data.devices.find((d) => d.id === grant.device_id);
  const editable = Boolean(device?.owned);
  return (
    <Card asChild className="mb-[18px] gap-0 overflow-hidden py-0">
      <article id={`connection-${grant.id}`}>
        <CardHeader className="flex items-center gap-3 border-b px-5 py-4">
          <Monitor
            size={18}
            className="text-primary shrink-0"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <CardTitle
              asChild
              className="block truncate font-sans text-[0.9375rem] leading-[1.4]"
            >
              <h2>{device?.name ?? "A computer"}</h2>
            </CardTitle>
            <small className="text-muted-foreground text-[0.75rem]">
              {grantLabel(grant, now)}
            </small>
          </div>
          {device && (
            <CardAction className="flex-none self-center">
              <DeviceStatus
                online={device.online}
                connectedAt={device.connected_at}
                now={now}
              />
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="px-0">
          {editable ? (
            <PermissionEditor
              key={`${grant.id}:${JSON.stringify(grant.permissions)}`}
              grant={grant}
              rules={data.rules}
              folders={data.folders.filter(
                (f) => f.device_id === grant.device_id
              )}
              busy={busy}
              save={async (input) => {
                await act("permissions", input);
              }}
            >
              <Button
                type="button"
                variant="destructive-outline"
                disabled={busy}
                onClick={async () =>
                  await act("disconnect", { grantId: grant.id })
                }
              >
                Disconnect from this computer
              </Button>
            </PermissionEditor>
          ) : (
            <ReadOnlyAccess grant={grant} />
          )}
        </CardContent>
      </article>
    </Card>
  );
}

function ReadOnlyAccess({ grant }: { grant: Grant }) {
  return (
    <>
      <ul className="divide-y">
        {capabilities(grant.permissions).map(
          ({ id, label, icon: Icon, on }) => (
            <li
              key={id}
              className={cn(
                "flex items-center gap-3 px-5 py-2.5",
                !on && "text-muted-foreground"
              )}
            >
              <Icon
                size={16}
                className={cn(on && "text-primary")}
                aria-hidden="true"
              />
              <span>{label}</span>
              <small
                className={cn(
                  "ml-auto",
                  on ? "text-success" : "text-muted-foreground"
                )}
              >
                {on ? "On" : "Off"}
              </small>
            </li>
          )
        )}
      </ul>
      <Separator />
      <p className="text-muted-foreground max-w-[76ch] px-5 pt-3 pb-[18px] text-[0.8125rem]">
        To change these, open the computer and choose Manage from this account.
      </p>
    </>
  );
}

function expiryLabel(expiresAt: number, now: number): string {
  const remainingMs = Math.max(0, expiresAt - now);
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return `Expires in ${minutes} min`;
}

function WebhookHostsCard({
  webhooks,
  now,
}: {
  webhooks: AgentWebhookHost[];
  now: number;
}) {
  return (
    <Card asChild className="mb-4 gap-0 overflow-hidden py-0">
      <article>
        <CardHeader className="flex items-center gap-3 border-b px-5 py-4">
          <Bell
            size={18}
            className="text-primary shrink-0"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <CardTitle asChild className="font-sans text-sm font-semibold">
              <h2>Wakeup notifications</h2>
            </CardTitle>
            <small className="text-muted-foreground text-xs">
              Active webhook destinations for this agent. Disconnecting the
              agent removes them immediately.
            </small>
          </div>
        </CardHeader>
        <CardContent className="px-0">
          <ul className="divide-y">
            {webhooks.map((entry) => (
              <li
                key={entry.host}
                className="flex items-center justify-between gap-3 px-5 py-3 text-sm"
              >
                <span className="min-w-0 truncate font-mono text-xs">
                  {entry.host}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {entry.count} active · {expiryLabel(entry.expiresAt, now)}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </article>
    </Card>
  );
}
