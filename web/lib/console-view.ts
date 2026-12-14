import { Blocks, FileText, Globe, Monitor, SquareTerminal } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { Permissions } from "../../src/shared/permissions";
import type { ConsoleData, Grant } from "./console-client";

export interface Capability {
  id: string;
  label: string;
  icon: LucideIcon;
  on: boolean;
}

/** The five rows the approval page shows, in the same order. */
export function capabilities(p: Permissions | null): Capability[] {
  return [
    {
      id: "files",
      label: "Files",
      icon: FileText,
      on: Boolean(p?.read || p?.write),
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: SquareTerminal,
      on: p !== null && p.terminal !== "off",
    },
    { id: "browser", label: "Browser", icon: Globe, on: Boolean(p?.browser) },
    { id: "mcp", label: "MCP servers", icon: Blocks, on: Boolean(p?.mcp) },
    { id: "desktop", label: "Desktop", icon: Monitor, on: Boolean(p?.desktop) },
  ];
}

/** Connections with a computer. Pending requests have none until approved. */
export function liveGrants(data: ConsoleData): Grant[] {
  return data.grants.filter(
    (g) => g.status !== "ended" && g.device_id !== null
  );
}

export function grantsForDevice(data: ConsoleData, deviceId: string) {
  return liveGrants(data).filter((g) => g.device_id === deviceId);
}

export function grantsForAgent(data: ConsoleData, agentId: string) {
  return liveGrants(data).filter((g) => g.agent_id === agentId);
}

export function deviceName(data: ConsoleData, id: string | null) {
  return data.devices.find((d) => d.id === id)?.name ?? "A computer";
}

/** Parses the UTC "YYYY-MM-DD HH:MM:SS" form the server sends for computers. */
export function sqlTime(value: string | null): number | null {
  return value === null ? null : Date.parse(`${value.replace(" ", "T")}Z`);
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 hours ago" or "in 18 hours"; under a minute reads "just now". */
/** The full date and time in the viewer's locale and time zone. */
export function localDateTime(at: number): string {
  return new Date(at).toLocaleString();
}

export function relativeTime(at: number, now: number): string {
  const diff = at - now;
  for (const [unit, size] of units) {
    if (Math.abs(diff) >= size) {
      return relative.format(Math.round(diff / size), unit);
    }
  }
  return "just now";
}

/** "2h 14m" for how long something has lasted; under a minute reads "<1m". */
export function elapsed(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) {
    return "<1m";
  }
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

export function grantLabel(grant: Grant, now: number): string {
  const when =
    grant.expires_at === null
      ? "Lasting access"
      : `Temporary, ends ${relativeTime(grant.expires_at, now)}`;
  // Connected from the Connect screen, within the machine's sharing limit.
  return grant.remote ? `${when} · shared by your account` : when;
}

export function greeting(hour: number): string {
  if (hour < 5) {
    return "Good night";
  }
  if (hour < 12) {
    return "Good morning";
  }
  return hour < 18 ? "Good afternoon" : "Good evening";
}

const areas: Record<string, string> = {
  files: "Files",
  shell: "Terminal",
  browser: "Browser",
  desktop: "Desktop",
  mcp: "MCP servers",
  bulk: "Transfer",
};

/** "files.read" becomes { area: "Files", action: "read" }. */
export function describeOperation(operation: string) {
  const [area = "", action = ""] = operation.split(".");
  return { area: areas[area] ?? area, action };
}
