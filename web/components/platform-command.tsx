import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { CommandBlock } from "./console-common";
import type { CommandTone } from "./console-common";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

type Platform = "unix" | "windows";

export function PlatformCommand({
  command,
  windowsCommand,
  tone = "console",
  children,
}: {
  command: string;
  windowsCommand: string;
  tone?: CommandTone;
  children?: (platform: Platform) => ReactNode;
}) {
  const [platform, setPlatform] = useState<Platform>("unix");
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Reads navigator.userAgent after SSR hydration to pick the OS tab.
  useEffect(() => {
    if (/Windows/i.test(navigator.userAgent)) {
      setPlatform("windows");
    }
  }, []);
  const variant = tone === "terminal" ? "pill" : "line";
  const hint =
    tone === "terminal"
      ? "text-muted-foreground mb-2.5 text-[0.875rem]"
      : "text-muted-foreground my-3 max-w-[76ch] text-[0.8125rem]";
  return (
    <Tabs
      value={platform}
      onValueChange={(value) => {
        setPlatform(value === "windows" ? "windows" : "unix");
      }}
    >
      <TabsList
        variant={variant}
        className="mt-4 mb-3"
        aria-label="Computer platform"
      >
        <TabsTrigger variant={variant} value="unix">
          Mac / Linux
        </TabsTrigger>
        <TabsTrigger variant={variant} value="windows">
          Windows
        </TabsTrigger>
      </TabsList>
      <TabsContent value="unix">
        <p className={hint}>
          Open Terminal, paste this command, then press Enter.
        </p>
        <CommandBlock
          key={command}
          command={command}
          label="Terminal command"
          tone={tone}
        />
      </TabsContent>
      <TabsContent value="windows">
        <p className={hint}>
          Open PowerShell, paste this command, then press Enter.
        </p>
        <CommandBlock
          key={windowsCommand}
          command={windowsCommand}
          label="PowerShell command"
          tone={tone}
        />
      </TabsContent>
      {children?.(platform)}
    </Tabs>
  );
}
