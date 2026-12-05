import { ArrowLeft, ChevronRight, Info, Monitor, Unplug } from "lucide-react";
import { useState } from "react";

import type { ConsoleData, Device } from "../lib/console-client";
import { grantLabel, grantsForDevice } from "../lib/console-view";
import { cn } from "../lib/utils";
import { Dither } from "./brand";
import {
  AgentAvatar,
  CapabilityIcons,
  DeviceStatus,
  EmptyState,
  PageTitle,
  consoleText,
  consoleTitle,
  useNow,
} from "./console-common";
import { DeviceSettings } from "./console-device-detail";
import type { Actions, Navigation } from "./device-console";
import { EnrollComputer } from "./enroll-computer";
import { RequesterName } from "./requester-name";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardHeader, CardContent, CardTitle } from "./ui/card";

const computerRow =
  "grid w-full grid-cols-[minmax(0,1.1fr)_minmax(130px,0.7fr)_minmax(0,2fr)_20px] items-center gap-x-[18px] gap-y-2.5 px-[18px] py-3.5 text-left narrow:grid-cols-[minmax(0,1fr)_auto]";

const chipLimit = 3;

export function ConsoleComputers({
  data,
  item,
  changePane,
  ...actions
}: Navigation & Actions & { data: ConsoleData }) {
  const device = data.devices.find((d) => d.id === item);
  if (device) {
    return (
      <ComputerDetail
        device={device}
        data={data}
        back={() => changePane("devices")}
        openAgent={(id) => changePane("agents", id)}
        {...actions}
      />
    );
  }
  return (
    <section>
      <PageTitle
        title="Computers"
        detail="Every computer your agents can reach, and who can use it."
      >
        <EnrollComputer data={data} />
      </PageTitle>
      {data.devices.length === 0 ? (
        <EmptyState
          art={
            <Dither
              art="empty-dandelion"
              fit="contain"
              className="mb-3.5 h-[130px] w-[110px]"
            />
          }
          title="No computers yet"
        >
          <p className="text-muted-foreground max-w-[490px]">
            Add a computer, then approve setup on it.
          </p>
        </EmptyState>
      ) : (
        <ComputerTable data={data} open={(id) => changePane("devices", id)} />
      )}
    </section>
  );
}

function ComputerTable({
  data,
  open,
}: {
  data: ConsoleData;
  open: (id: string) => void;
}) {
  const now = useNow();
  return (
    <Card className="mb-[18px] gap-0 overflow-hidden py-0">
      <div
        className={cn(
          computerRow,
          "text-muted-foreground bg-secondary py-2.5 text-[0.75rem]"
        )}
        aria-hidden="true"
      >
        <span>Computer</span>
        <span>Status</span>
        <span className="narrow:hidden">Agents with access</span>
      </div>
      <ul aria-label="Computers">
        {data.devices.map((d) => {
          const grants = grantsForDevice(data, d.id);
          return (
            <li key={d.id}>
              <button
                type="button"
                className={cn(
                  computerRow,
                  "hover:bg-secondary border-t transition-colors duration-120"
                )}
                onClick={() => {
                  open(d.id);
                }}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Monitor
                    size={18}
                    className="text-primary shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <strong className="block min-w-0 truncate font-semibold">
                      {d.name}
                    </strong>
                    {!d.owned && (
                      <small className="block text-[0.75rem] text-[color-mix(in_srgb,var(--mark-accent)_60%,var(--ink))]">
                        Not managed by this account
                      </small>
                    )}
                  </span>
                </span>
                <span>
                  <DeviceStatus
                    online={d.online}
                    lastSeen={d.last_seen_at}
                    connectedAt={d.connected_at}
                    now={now}
                    stacked
                  />
                </span>
                <span className="narrow:col-span-full narrow:row-start-2 flex min-w-0 flex-wrap gap-1.5">
                  {grants.length === 0 && (
                    <small className="text-muted-foreground">No agents</small>
                  )}
                  {grants.slice(0, chipLimit).map((g) => (
                    <Badge
                      key={g.id}
                      variant="outline"
                      className="max-w-full min-w-0 gap-1.5 rounded-md bg-[var(--paper)] px-1 py-0.5 text-[0.8125rem] font-normal"
                    >
                      <AgentAvatar name={g.agent_name} size="sm" />
                      <span className="block max-w-[130px] min-w-0 truncate">
                        <RequesterName name={g.agent_name} />
                      </span>
                      <CapabilityIcons permissions={g.permissions} />
                    </Badge>
                  ))}
                  {grants.length > chipLimit && (
                    <Badge
                      variant="outline"
                      className="text-muted-foreground rounded-md"
                    >
                      +{grants.length - chipLimit} more
                    </Badge>
                  )}
                </span>
                <span className="text-muted-foreground narrow:hidden">
                  <ChevronRight size={17} aria-hidden="true" />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Ends all access to this computer, pending setups included, after a second click. */
function DisconnectAll({
  deviceId,
  act,
  busy,
}: Actions & { deviceId: string }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button
        variant="destructive-outline"
        size="sm"
        className="ml-auto self-center"
        disabled={busy}
        onClick={() => {
          setConfirming(true);
        }}
      >
        <Unplug />
        Disconnect all agents
      </Button>
    );
  }
  return (
    <span className="ml-auto flex flex-wrap items-center gap-2 self-center">
      <Button
        variant="destructive"
        size="sm"
        disabled={busy}
        onClick={async () => {
          await act("disconnect-device", { deviceId });
          setConfirming(false);
        }}
      >
        End all access to this computer
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => {
          setConfirming(false);
        }}
      >
        Cancel
      </Button>
    </span>
  );
}

function ComputerDetail({
  device,
  data,
  back,
  openAgent,
  ...actions
}: Actions & {
  device: Device;
  data: ConsoleData;
  back: () => void;
  openAgent: (id: string) => void;
}) {
  const now = useNow();
  const grants = grantsForDevice(data, device.id);
  return (
    <section>
      <Button
        variant="ghost"
        size="sm"
        className="mb-3.5 -ml-2.5"
        onClick={back}
      >
        <ArrowLeft />
        All computers
      </Button>
      <header className="mb-5.5 flex min-w-0 items-center gap-4 max-md:flex-wrap">
        <span className="text-primary grid size-13 shrink-0 place-items-center rounded-[14px] bg-[var(--accent-soft)]">
          <Monitor size={22} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className={cn(consoleTitle, "mb-1 block min-w-0 truncate")}>
            {device.name}
          </h1>
          <DeviceStatus
            online={device.online}
            lastSeen={device.last_seen_at}
            connectedAt={device.connected_at}
            now={now}
          />
        </div>
      </header>
      {!device.owned && (
        <Alert
          role="note"
          className="mb-[18px] border-[color-mix(in_srgb,var(--mark-accent)_45%,var(--rule))] bg-[color-mix(in_srgb,var(--mark-accent)_8%,var(--card))]"
        >
          <Info size={18} aria-hidden="true" />
          <AlertDescription className="text-foreground min-w-0">
            <strong>
              Your agent reaches this computer, but your account doesn't manage
              it.
            </strong>
            <p className={consoleText}>
              Add it to your account to change permissions and saved folders
              from here. You'll approve that on the computer; its connections
              stay as they are.
            </p>
            <EnrollComputer
              data={data}
              label="Manage from this account"
              variant="outline"
            />
          </AlertDescription>
        </Alert>
      )}
      <Card asChild className="mb-[18px] gap-0 overflow-hidden py-0">
        <article>
          <CardHeader className="flex items-baseline gap-2.5 px-5 pt-4 pb-2.5">
            <CardTitle
              asChild
              className="font-heading font-serif text-[1.3125rem] leading-[1.35]"
            >
              <h2>Agents with access</h2>
            </CardTitle>
            <small className="text-muted-foreground tabular-nums">
              {grants.length}
            </small>
            {device.owned && grants.length > 1 && (
              <DisconnectAll deviceId={device.id} {...actions} />
            )}
          </CardHeader>
          <CardContent className="px-0">
            {grants.length === 0 && (
              <p className="text-muted-foreground max-w-[76ch] px-5 pt-1 pb-[18px] text-[0.8125rem]">
                No agent can use this computer. Ask your agent for a setup link.
              </p>
            )}
            <ul>
              {grants.map((g) => (
                <li
                  key={g.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3.5 gap-y-2 border-t px-5 py-3 max-md:grid-cols-[auto_minmax(0,1fr)_auto]"
                >
                  <AgentAvatar name={g.agent_name} />
                  <span className="min-w-0">
                    <strong className="block min-w-0 truncate">
                      <RequesterName name={g.agent_name} />
                    </strong>
                    <small className="text-muted-foreground block text-[0.75rem]">
                      {grantLabel(g, now)}
                    </small>
                  </span>
                  <CapabilityIcons
                    permissions={g.permissions}
                    className="max-md:col-start-2 max-md:col-end-[-1] max-md:row-start-2"
                  />
                  {g.agent_id && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        openAgent(g.agent_id!);
                      }}
                    >
                      Manage
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </article>
      </Card>
      {device.owned && (
        <DeviceSettings
          key={device.id}
          device={device}
          data={data}
          {...actions}
        />
      )}
    </section>
  );
}
