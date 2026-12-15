import {
  createFileRoute,
  Link,
  stripSearchParams,
} from "@tanstack/react-router";
import type { SearchSchemaInput } from "@tanstack/react-router";

import {
  McpCopyAction,
  McpHandoffAction,
} from "../components/mcp-install-action";
import { SiteHeader, SiteFooter, sitePage } from "../components/site-chrome";
import { Button } from "../components/ui/button";
import {
  appHandoff,
  appNames,
  appSelection,
  connectionPrompt,
  installPrompt,
  mcpApps,
} from "../lib/mcp-apps";
import type { AppName, AppSetup } from "../lib/mcp-apps";
import { reportAppSelected } from "../lib/product-events";
import { pageHead } from "../lib/site";

const appButtons = "flex flex-wrap gap-2";
const installGap = "my-3";

export const Route = createFileRoute("/connect-ai")({
  validateSearch: ({
    app,
  }: { app?: AppName | "A coding agent" } & SearchSchemaInput): {
    app: AppName | "A coding agent";
  } => ({
    app:
      app === "A coding agent"
        ? app
        : (appNames.find((name) => name === app) ?? "Claude"),
  }),
  search: { middlewares: [stripSearchParams({ app: "Claude" })] },
  head: () =>
    pageHead({
      path: "/connect-ai",
      title: "Connect your AI to your computer · Hither",
      description:
        "Add Hither to your AI app, then approve the connection on your computer.",
    }),
  component: ConnectAI,
});

function ConnectAI() {
  const { app: requestedApp } = Route.useSearch();
  const app = requestedApp === "A coding agent" ? "Claude Code" : requestedApp;
  const { visitor } = Route.useRouteContext();
  const { origin } = visitor;
  const setup = mcpApps(origin)[app];
  const url = `${origin}/mcp`;

  return (
    <div className={sitePage}>
      <SiteHeader />
      <main className="mx-auto max-w-[840px] px-6 py-14">
        <h1 className="text-[clamp(2.25rem,6vw,4rem)]">Connect your AI</h1>
        <p>Add Hither to your AI app, then approve access on your computer.</p>
        <nav aria-label="AI apps" className={`${appButtons} my-6`}>
          {appNames.map((name) => (
            <Button
              key={name}
              asChild
              variant={app === name ? "default" : "outline"}
              size="site"
            >
              <Link
                to="/connect-ai"
                search={{ app: name }}
                aria-current={app === name ? "page" : undefined}
                resetScroll={false}
              >
                {name}
              </Link>
            </Button>
          ))}
        </nav>
        <AppInstructions key={app} app={app} setup={setup} url={url} />
        <section className="mt-8">
          <h2 className="font-normal">After you sign in</h2>
          <p className="my-2">
            Send this to your AI. Open the link it gives you on the computer you
            want to connect and approve the permissions there.
          </p>
          <blockquote className="my-3 border-l-2 pl-3">
            {connectionPrompt}
          </blockquote>
          <McpCopyAction
            label="Copy connection message"
            value={connectionPrompt}
          />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

function primaryActionLabel(setup: AppSetup): string | null {
  if (setup.launch) {
    return setup.launch.label;
  }
  return setup.plugin ? "Copy plugin command" : null;
}

function AppInstructions({
  app,
  setup,
  url,
}: {
  app: AppName;
  setup: AppSetup;
  url: string;
}) {
  const primaryLabel = primaryActionLabel(setup);
  const prompt =
    setup.prompt ??
    (setup.command && installPrompt(setup.command, setup.afterAdd));

  return (
    <section
      className="bg-card rounded-[12px] border p-[clamp(16px,4vw,28px)]"
      aria-labelledby="app-setup"
    >
      <h2 id="app-setup" className="font-normal">
        {app}
      </h2>
      <p className={installGap}>{setup.step}</p>
      <div className={appButtons}>
        {primaryLabel && (
          <McpHandoffAction
            label={primaryLabel}
            handoff={appHandoff(app, setup, url, "connect_ai")}
            variant="default"
          />
        )}
        {prompt && (
          <McpCopyAction
            label="Copy setup message"
            value={prompt}
            variant={primaryLabel ? "outline" : "default"}
            selection={appSelection(app, "connect_ai", "copy_setup")}
          />
        )}
        {setup.launch?.fallback && (
          <Button asChild variant="outline" size="site">
            <a
              href={setup.launch.fallback.href}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                reportAppSelected(appSelection(app, "connect_ai", "open_link"));
              }}
            >
              {setup.launch.fallback.label}
            </a>
          </Button>
        )}
        <McpCopyAction
          label="Copy MCP link"
          value={url}
          selection={appSelection(app, "connect_ai", "copy_mcp_url")}
        />
      </div>
      <p className={`${installGap} wrap-anywhere`}>
        <code>{url}</code>
      </p>
      {setup.plugin && (
        <p className={`${installGap} text-muted-foreground text-[0.875rem]`}>
          Plugin (adds server and skill): <code>{setup.plugin.command}</code>.{" "}
          {setup.plugin.next}
        </p>
      )}
      {setup.command && <ManualSetup app={app} command={setup.command} />}
      <p className={installGap}>
        <a href={`/docs/apps#${setup.section}`}>Full setup guide</a>
      </p>
    </section>
  );
}

function ManualSetup({ app, command }: { app: AppName; command: string }) {
  return (
    <details className={installGap}>
      <summary className="text-muted-foreground cursor-pointer text-[0.875rem] leading-[1.6]">
        Install from the terminal
      </summary>
      <pre className="bg-secondary overflow-x-auto p-4">
        <code>{command}</code>
      </pre>
      <McpCopyAction
        label="Copy install command"
        value={command}
        selection={appSelection(app, "connect_ai", "copy_setup")}
      />
    </details>
  );
}
