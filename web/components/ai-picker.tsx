import { Link } from "@tanstack/react-router";
import { ArrowRight, ChevronDown, Link2 } from "lucide-react";

import antigravity from "../assets/ai/antigravity.svg";
import claude from "../assets/ai/claude.svg";
import claudeCode from "../assets/ai/claudecode.svg";
import codex from "../assets/ai/codex.svg";
import cursor from "../assets/ai/cursor.svg";
import gemini from "../assets/ai/gemini.svg";
import grok from "../assets/ai/grok.svg";
import grokBot from "../assets/ai/grokbot.webp";
import hermesAgent from "../assets/ai/hermesagent.svg";
import instinct from "../assets/ai/instinct.webp";
import openai from "../assets/ai/openai.svg";
import openClaw from "../assets/ai/openclaw.svg";
import poke from "../assets/ai/poke.webp";
import vsCode from "../assets/ai/vscode.svg";
import { appHandoff, appSelection, mcpApps } from "../lib/mcp-apps";
import type { AppName, Handoff } from "../lib/mcp-apps";
import { cn } from "../lib/utils";
import { followHandoff, startHandoff } from "./handoff-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** Monochrome logos take the text color through a CSS mask. */
export interface AppIcon {
  src: string;
  mono?: boolean;
  rounded?: boolean;
}

export interface CatalogApp {
  app: AppName;
  label?: string;
  icon: AppIcon;
}

interface PickerPair {
  left: CatalogApp;
  right: CatalogApp;
}

export const appCatalog: CatalogApp[] = [
  { app: "Claude", icon: { src: claude } },
  { app: "ChatGPT", icon: { src: openai, mono: true } },
  { app: "Gemini", icon: { src: gemini } },
  { app: "Poke", icon: { src: poke, rounded: true } },
  { app: "Grok", icon: { src: grok, mono: true } },
  { app: "Instinct", icon: { src: instinct, rounded: true } },
  { app: "Claude Code", icon: { src: claudeCode, mono: true } },
  { app: "Codex", icon: { src: codex, mono: true } },
  { app: "Antigravity", icon: { src: antigravity } },
  { app: "Cursor", icon: { src: cursor, mono: true } },
  { app: "VS Code", icon: { src: vsCode } },
  { app: "OpenClaw", icon: { src: openClaw } },
  {
    app: "Hermes Agent",
    label: "Hermes",
    icon: { src: hermesAgent, mono: true },
  },
];

const triggerIcons: CatalogApp[] = [
  appCatalog[0]!,
  appCatalog[1]!,
  appCatalog[2]!,
  appCatalog[3]!,
];

const pickerPairs: PickerPair[] = [
  {
    left: { app: "Claude", icon: { src: claude } },
    right: {
      app: "Claude Code",
      label: "Claude Code",
      icon: { src: claudeCode, mono: true },
    },
  },
  {
    left: { app: "ChatGPT", icon: { src: openai, mono: true } },
    right: { app: "Codex", icon: { src: codex, mono: true } },
  },
  {
    left: { app: "Gemini", icon: { src: gemini } },
    right: { app: "Antigravity", icon: { src: antigravity } },
  },
  {
    left: { app: "Grok", icon: { src: grok, mono: true } },
    right: { app: "Grok Bot", icon: { src: grokBot, rounded: true } },
  },
  {
    left: { app: "Poke", icon: { src: poke, rounded: true } },
    right: { app: "Instinct", icon: { src: instinct, rounded: true } },
  },
  {
    left: { app: "VS Code", icon: { src: vsCode } },
    right: { app: "Cursor", icon: { src: cursor, mono: true } },
  },
  {
    left: {
      app: "Hermes Agent",
      label: "Hermes",
      icon: { src: hermesAgent, mono: true },
    },
    right: { app: "OpenClaw", icon: { src: openClaw } },
  },
];

const itemClass =
  "group/pick text-foreground focus:bg-secondary data-[highlighted]:bg-secondary min-w-0 flex items-center gap-2 rounded-[8px] px-2 py-2.5 text-[0.84375rem] leading-snug sm:gap-2.5 sm:px-3 sm:text-[0.90625rem]";
const hintClass =
  "text-foreground/70 group-data-[highlighted]/pick:text-primary ml-auto shrink-0 text-[0.71875rem] font-medium group-data-[highlighted]/pick:opacity-100";

export function AppLogo({
  icon,
  className = "size-[18px]",
}: {
  icon: AppIcon;
  className?: string;
}) {
  if (icon.mono) {
    return (
      <span
        className={cn(
          "inline-block flex-none bg-current mask-contain mask-center mask-no-repeat",
          className
        )}
        style={{
          maskImage: `url("${icon.src}")`,
          WebkitMaskImage: `url("${icon.src}")`,
        }}
        aria-hidden="true"
      />
    );
  }
  return (
    <img
      className={cn(
        "inline-block flex-none object-contain",
        icon.rounded && "rounded-sm",
        className
      )}
      src={icon.src}
      alt=""
      width={28}
      height={28}
    />
  );
}

/** Wide, left-aligned paired-row app menu with clear Open / Copy action labels. */
export function ConnectAiMenu({
  origin,
  open,
  onOpenChange,
  label = "Connect an AI",
  triggerAriaLabel = "Choose your AI app",
}: {
  origin: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label?: string;
  triggerAriaLabel?: string;
}) {
  const url = `${origin}/mcp`;
  const apps = mcpApps(origin);
  const handoff = (app: AppName) => appHandoff(app, apps[app], url, "landing");
  const copyKind = (app: AppName): string => {
    const setup = apps[app];
    if (setup.plugin || setup.command) {
      return "Copy cmd";
    }
    return "Copy prompt";
  };
  const close = () => {
    onOpenChange(false);
  };

  return (
    <div className="landing-picker-wrap">
      <span className="landing-picker-label">{label}</span>
      <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          className="landing-btn-picker"
          aria-label={triggerAriaLabel}
        >
          {triggerIcons.map((entry, index) => (
            <span key={entry.app} className="inline-flex items-center gap-1.5">
              {index > 0 && (
                <span className="landing-btn-picker-sep" aria-hidden="true" />
              )}
              <AppLogo icon={entry.icon} className="size-[20px]" />
            </span>
          ))}
          <ChevronDown
            className="landing-chevron ml-0.5 size-4 opacity-70"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="landing-picker-content z-50 max-h-[min(560px,var(--radix-dropdown-menu-content-available-height,72vh))] w-[min(480px,calc(100vw-16px))] overflow-y-auto rounded-[12px] border p-2 font-sans"
          align="start"
          sideOffset={8}
          collisionPadding={8}
        >
          {pickerPairs.map((pair) => (
            <div
              key={`${pair.left.app}-${pair.right.app}`}
              className="grid grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] items-center gap-x-1"
            >
              <PickerItem
                item={pair.left}
                handoff={handoff(pair.left.app)}
                copyLabel={copyKind(pair.left.app)}
                close={close}
              />
              <span className="bg-border my-2 h-5 w-px" aria-hidden="true" />
              <PickerItem
                item={pair.right}
                handoff={handoff(pair.right.app)}
                copyLabel={copyKind(pair.right.app)}
                close={close}
              />
            </div>
          ))}
          <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] items-center gap-x-1 border-t pt-1.5">
            <DropdownMenuItem
              className={itemClass}
              onSelect={() => {
                void startHandoff({
                  copy: url,
                  message: "Copied MCP URL.",
                  selection: appSelection("Other", "landing", "copy_mcp_url"),
                });
              }}
            >
              <Link2 className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Copy MCP link</span>
            </DropdownMenuItem>
            <span className="bg-border my-2 h-5 w-px" aria-hidden="true" />
            <DropdownMenuItem asChild className={itemClass}>
              <Link to="/connect-ai">
                <span className="truncate">All apps</span>
                <ArrowRight
                  className="text-muted-foreground ml-auto size-4 shrink-0"
                  aria-hidden="true"
                />
              </Link>
            </DropdownMenuItem>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function PickerItem({
  item,
  handoff,
  copyLabel,
  close,
}: {
  item: CatalogApp;
  handoff: Handoff;
  copyLabel: string;
  close: () => void;
}) {
  const name = item.label ?? item.app;
  if (handoff.href === undefined) {
    return (
      <DropdownMenuItem
        className={itemClass}
        aria-label={`${item.app}: copy setup`}
        onSelect={() => {
          void startHandoff(handoff);
        }}
      >
        <AppLogo icon={item.icon} className="size-[18px]" />
        <span className="truncate">{name}</span>
        <span className={hintClass}>{copyLabel}</span>
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem asChild className={itemClass}>
      <a
        href={handoff.href}
        target="_blank"
        rel="noopener"
        aria-label={`${item.app}: open setup`}
        onClick={(event) => {
          followHandoff(event, handoff);
          close();
        }}
      >
        <AppLogo icon={item.icon} className="size-[18px]" />
        <span className="truncate">{name}</span>
        <span className={hintClass}>Open</span>
      </a>
    </DropdownMenuItem>
  );
}
