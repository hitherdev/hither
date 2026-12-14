import { Bell, ChevronDown, Folder, FolderPlus, Share2 } from "lucide-react";
import { useState } from "react";
import type { SubmitEvent } from "react";

import {
  allPermissions,
  describeFileAccess,
} from "../../src/shared/permissions";
import type { Permissions } from "../../src/shared/permissions";
import type { ConsoleData, Device } from "../lib/console-client";
import type { Actions } from "./device-console";
import { ToolControls } from "./permission-controls";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";

const folderField =
  "flex min-w-40 flex-1 flex-col items-stretch gap-[9px] text-[0.75rem]";

/** Settings only an account that manages the computer can change. */
export function DeviceSettings({
  device,
  data,
  act,
  busy,
}: Actions & { device: Device; data: ConsoleData }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [tools, setTools] = useState<Permissions>(
    device.permissions ?? allPermissions
  );
  const folders = data.folders.filter((f) => f.device_id === device.id);
  async function addFolder(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (await act("folder", { deviceId: device.id, name, path })) {
      setName("");
      setPath("");
    }
  }
  return (
    <>
      <Card asChild className="mb-[18px] gap-0 overflow-hidden py-0">
        <article>
          <CardHeader className="flex items-center gap-2.5 px-5 pt-4 pb-2.5">
            <Bell
              size={18}
              className="text-primary shrink-0"
              aria-hidden="true"
            />
            <CardTitle
              asChild
              className="font-serif text-[1.25rem] leading-[1.4] font-normal"
            >
              <h2>Agent notifications</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-5 pt-1 pb-5">
            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-1">
                <Label htmlFor={`notify-agents-${device.id}`}>
                  Notify agents
                </Label>
                <p className="text-muted-foreground text-sm">
                  Wake connected agents when background work, approvals, or
                  transfers finish on this computer.
                </p>
              </div>
              <Switch
                id={`notify-agents-${device.id}`}
                checked={device.notify_agents}
                disabled={busy}
                onCheckedChange={async (checked) => {
                  await act("device", {
                    deviceId: device.id,
                    notifyAgents: checked,
                  });
                }}
              />
            </div>
          </CardContent>
        </article>
      </Card>
      <Card asChild className="mb-[18px] gap-0 overflow-hidden py-0">
        <article>
          <CardHeader className="flex items-baseline gap-2.5 px-5 pt-4 pb-2.5">
            <CardTitle
              asChild
              className="font-heading font-serif text-[1.3125rem] leading-[1.35]"
            >
              <h2>Saved folders</h2>
            </CardTitle>
            <small className="text-muted-foreground tabular-nums">
              {folders.length}
            </small>
          </CardHeader>
          <CardContent className="px-0">
            <p className="text-muted-foreground mb-4 max-w-[76ch] px-5">
              Save a folder once, then allow or block it for each agent.
            </p>
            {folders.length > 0 && (
              <ul>
                {folders.map((f) => (
                  <li
                    key={f.id}
                    className="grid grid-cols-[auto_minmax(0,0.6fr)_minmax(0,1fr)] items-center gap-2.5 border-t px-5 py-2.5"
                  >
                    <Folder
                      size={16}
                      className="text-primary"
                      aria-hidden="true"
                    />
                    <strong className="block min-w-0 truncate">{f.name}</strong>
                    <code className="text-muted-foreground block min-w-0 truncate text-[0.75rem]">
                      {f.path}
                    </code>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="flex flex-wrap items-end gap-3 border-t px-5 pt-4 pb-5"
              onSubmit={addFolder}
            >
              <label className={folderField}>
                Name
                <Input
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  placeholder="Receipts"
                  required
                  maxLength={80}
                />
              </label>
              <label className={folderField}>
                Path
                <Input
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value);
                  }}
                  placeholder="~/Documents/Receipts"
                  required
                  maxLength={1000}
                />
              </label>
              <Button type="submit" variant="outline" disabled={busy}>
                <FolderPlus />
                Save folder
              </Button>
            </form>
          </CardContent>
        </article>
      </Card>
      <SharingLimit device={device} />
      <Card className="mb-[18px] gap-0 overflow-hidden py-0">
        <Collapsible>
          <CollapsibleTrigger
            aria-label="Limits for every agent"
            className="group flex w-full items-center justify-between gap-3 px-5 py-4 text-left data-[state=open]:border-b"
          >
            <span className="grid gap-0.5">
              <strong>Limits for every agent</strong>
              <small className="text-muted-foreground text-sm">
                Turn a tool off here to block it on this computer for all
                agents.
              </small>
            </span>
            <ChevronDown className="text-muted-foreground size-4 shrink-0 group-data-[state=open]:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent
            forceMount
            className="grid gap-4 p-5 data-[state=closed]:hidden"
          >
            <ToolControls value={tools} onChange={setTools} />
            <div className="flex flex-wrap gap-2.5">
              <Button
                variant="outline"
                disabled={busy}
                onClick={async () =>
                  await act("device", {
                    deviceId: device.id,
                    permissions: tools,
                  })
                }
              >
                Save limits
              </Button>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>
    </>
  );
}

/**
 * What the person at the machine lets this account give other agents from
 * the Connect screen. Read-only here: only the machine can change it.
 */
function SharingLimit({ device }: { device: Device }) {
  const { sharing } = device;
  const items = sharing
    ? [
        describeFileAccess(sharing.permissions) &&
          `Files: ${describeFileAccess(sharing.permissions)}`,
        sharing.permissions.terminal !== "off" &&
          `Terminal: ${sharing.permissions.terminal}`,
        sharing.permissions.browser && "Browser",
        sharing.permissions.desktop && "Desktop",
        sharing.mcpServers.length > 0 &&
          `MCP servers: ${sharing.mcpServers.map((s) => s.name).join(", ")}`,
      ].filter((item): item is string => Boolean(item))
    : [];
  return (
    <Card asChild className="mb-[18px] gap-0 overflow-hidden py-0">
      <article>
        <CardHeader className="flex items-center gap-2.5 px-5 pt-4 pb-2.5">
          <Share2
            size={18}
            className="text-primary shrink-0"
            aria-hidden="true"
          />
          <CardTitle
            asChild
            className="font-serif text-[1.25rem] leading-[1.4] font-normal"
          >
            <h2>Connect other agents</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 px-5 pb-5 text-[0.875rem]">
          {sharing ? (
            <>
              <p>
                When you connect a new agent to Hither, you can give it this
                machine with up to:
              </p>
              <ul className="list-disc pl-5" aria-label="Sharing limit">
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>Off. Each new agent needs approval on this machine.</p>
          )}
          <p className="text-muted-foreground text-[0.75rem]">
            Set on the machine. To change or stop it, run{" "}
            <code>hither sharing change</code> or{" "}
            <code>hither sharing stop</code> there.
          </p>
        </CardContent>
      </article>
    </Card>
  );
}
