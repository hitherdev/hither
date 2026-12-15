import {
  AppWindow,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Disc3,
  Download,
  Laptop,
  ShieldCheck,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { useMacInstallers } from "../lib/mac-release";
import { useOpenHither } from "../lib/open-hither";
import { CommandBlock } from "./console-common";
import type { CommandTone } from "./console-common";
import { Button } from "./ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

type Platform = "mac" | "windows" | "linux";
const platformNames: Record<Platform, string> = {
  mac: "Mac",
  windows: "Windows",
  linux: "Linux",
};

function visitorPlatform(userAgent: string): Platform {
  if (/Windows/i.test(userAgent)) {
    return "windows";
  }
  return /Linux|X11/i.test(userAgent) && !/Android/i.test(userAgent)
    ? "linux"
    : "mac";
}

interface Commands {
  command: string;
  windowsCommand: string;
  setupCode: string;
  tone?: CommandTone;
}

/**
 * One way in for every computer: open Hither. When nothing opens, or the
 * person says they don't have it, the page shows how to install it here.
 */
export function InstallHelper({
  phone = false,
  ...commands
}: Commands & { phone?: boolean }) {
  const [platform, setPlatform] = useState<Platform>("mac");
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Reads navigator.userAgent after SSR hydration to pick the OS tab.
  useEffect(() => {
    setPlatform(visitorPlatform(navigator.userAgent));
  }, []);
  const [installing, setInstalling] = useState(false);
  const installers = useMacInstallers();
  const install = () => {
    setInstalling(true);
    if (platform === "mac" && installers.mine && !installing) {
      startDownload(installers.mine);
    }
  };
  const open = useOpenHither(install);
  return (
    <>
      {phone && <PhoneHint />}
      {installing && (
        <InstallSteps
          {...commands}
          installers={installers}
          platform={platform}
          setPlatform={setPlatform}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button
          asChild
          size={installing ? "default" : "lg"}
          variant={installing ? "outline" : "default"}
        >
          <a
            href={`hither://connect?code=${commands.setupCode}`}
            onClick={open.onClick}
          >
            <ArrowUpRight aria-hidden="true" />
            Open in Hither
          </a>
        </Button>
        {!installing && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-2 text-sm"
            onClick={install}
          >
            <Download className="size-4" aria-hidden="true" />I don’t have
            Hither
          </button>
        )}
      </div>
    </>
  );
}

function startDownload(path: string) {
  const link = document.createElement("a");
  link.href = path;
  link.download = "";
  link.click();
}

function InstallSteps({
  installers,
  platform,
  setPlatform,
  ...commands
}: Commands & {
  installers: ReturnType<typeof useMacInstallers>;
  platform: Platform;
  setPlatform: (platform: Platform) => void;
}) {
  return (
    <Tabs
      className="mb-6"
      value={platform}
      onValueChange={(value) => {
        setPlatform(value as Platform);
      }}
    >
      <TabsList variant="line" aria-label="Computer platform" className="mb-6">
        {(["mac", "windows", "linux"] as const).map((value) => (
          <TabsTrigger key={value} variant="line" value={value}>
            {platformNames[value]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="mac">
        {installers.mine ? (
          <MacSteps {...commands} installers={installers} />
        ) : (
          <CommandSteps
            command={commands.command}
            app="Terminal"
            tone={commands.tone}
          />
        )}
      </TabsContent>
      <TabsContent value="windows">
        <CommandSteps
          command={commands.windowsCommand}
          app="PowerShell"
          tone={commands.tone}
        />
      </TabsContent>
      <TabsContent value="linux">
        <CommandSteps
          command={commands.command}
          app="Terminal"
          tone={commands.tone}
        />
      </TabsContent>
    </Tabs>
  );
}

const quietLink =
  "text-muted-foreground hover:text-foreground underline underline-offset-3";

function MacSteps({
  command,
  setupCode,
  tone,
  installers,
}: Commands & { installers: ReturnType<typeof useMacInstallers> }) {
  return (
    <>
      <ol className="grid gap-5">
        <InstallStep icon={<Disc3 />} title="Drag Hither into Applications">
          It’s in your downloads.{" "}
          <a href={installers.mine ?? ""} download className={quietLink}>
            Download again
          </a>
          {installers.other && (
            <>
              {" · "}
              <a href={installers.other} download className={quietLink}>
                {installers.otherName}
              </a>
            </>
          )}
        </InstallStep>
        <InstallStep icon={<AppWindow />} title="Open it and paste this code">
          <SetupCode code={setupCode} />
        </InstallStep>
        <InstallStep icon={<ShieldCheck />} title="Blocked by your Mac?">
          System Settings → Privacy &amp; Security → Open Anyway
        </InstallStep>
      </ol>
      <div className="mt-5 border-t pt-3">
        <Collapsible>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="group text-muted-foreground hover:text-foreground flex min-h-9 w-full items-center gap-2 text-sm"
            >
              <SquareTerminal className="size-4" aria-hidden="true" />
              Use Terminal instead
              <ChevronDown className="ml-auto size-4 group-data-[state=open]:rotate-180" />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CommandBlock
              key={command}
              command={command}
              label="Terminal command"
              tone={tone}
            />
          </CollapsibleContent>
        </Collapsible>
      </div>
    </>
  );
}

function InstallStep({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3.5">
      <span
        className="text-primary mt-0.5 flex-none [&>svg]:size-5"
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="min-w-0 leading-snug">
        <strong className="font-semibold">{title}</strong>
        <div className="text-muted-foreground mt-0.5 text-sm">{children}</div>
      </div>
    </li>
  );
}

function CommandSteps({
  command,
  app,
  tone,
}: {
  command: string;
  app: string;
  tone?: CommandTone;
}) {
  return (
    <>
      <p className="flex items-center gap-2.5 font-semibold">
        <SquareTerminal className="text-primary size-5" aria-hidden="true" />
        Paste this into {app}
      </p>
      <CommandBlock
        key={command}
        command={command}
        label={`${app} command`}
        tone={tone}
      />
    </>
  );
}

function SetupCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="bg-secondary mt-2 flex w-fit items-center gap-2 rounded-md pl-3">
      <code className="text-foreground font-mono text-base select-all">
        {code}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={copied ? "Code copied" : "Copy code"}
        onClick={async () => {
          await navigator.clipboard.writeText(code);
          setCopied(true);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </span>
  );
}

function PhoneHint() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="bg-secondary mb-5 flex flex-wrap items-center gap-3 rounded-md px-4 py-3 text-sm">
      <Laptop className="text-primary size-5 flex-none" aria-hidden="true" />
      <span className="min-w-0 flex-1">Open this page on the computer</span>
      <Button
        type="button"
        variant="outline"
        onClick={async () => {
          await navigator.clipboard.writeText(window.location.href);
          setCopied(true);
        }}
      >
        {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy link"}
      </Button>
    </div>
  );
}
