import { Download, Monitor, BookOpen } from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { setupCommands } from "../../src/server/setup-commands";
import { agentGuides, guideHeading, resolveDoc } from "../lib/agent-docs";
import type { ConsoleData } from "../lib/console-client";
import { useVisitor } from "../lib/visitor";
import { PageTitle, consoleText } from "./console-common";
import type { Pane } from "./device-console";
import { EnrollComputer } from "./enroll-computer";
import { PlatformCommand } from "./platform-command";
import { Button } from "./ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./ui/card";

export function HelperPane({
  data,
  signedIn,
  signIn,
}: {
  data?: ConsoleData;
  signedIn: boolean;
  signIn: () => void;
}) {
  const { origin } = useVisitor();
  return (
    <section>
      <PageTitle
        title="Computer helper"
        detail="Install the helper on the computer your agent will use."
      />
      <Card className="mb-[18px] max-w-[900px] gap-[18px]">
        <CardHeader className="flex items-start gap-3.5">
          <Monitor className="text-primary mt-0.5 shrink-0" />
          <div>
            <CardTitle
              asChild
              className="mb-1.5 font-sans text-[1rem] leading-[1.4]"
            >
              <h2>Add a computer to your account</h2>
            </CardTitle>
            <CardDescription className="text-xs">
              Set up a new computer or add one you already connected.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <p className={consoleText}>
            Approve account management in your computer's terminal. Existing
            agent connections are kept.
          </p>
          {signedIn ? (
            <EnrollComputer data={data} />
          ) : (
            <Button onClick={signIn}>Sign in to add a computer</Button>
          )}
        </CardContent>
      </Card>
      <Card className="mb-[18px] max-w-[900px] gap-[18px]">
        <CardHeader className="flex items-start gap-3.5">
          <Download className="text-primary mt-0.5 shrink-0" />
          <div>
            <CardTitle
              asChild
              className="mb-1.5 font-sans text-[1rem] leading-[1.4]"
            >
              <h2>Install without an account</h2>
            </CardTitle>
            <CardDescription className="text-xs">
              Install now and connect an agent later.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2.5">
            <Button asChild>
              <a href="/client.command" download>
                <Download />
                Download for Mac
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href="/client.sh" download>
                <Download />
                Download for Linux
              </a>
            </Button>
          </div>
          <p className="text-muted-foreground my-3 max-w-[76ch] text-[0.75rem] leading-[1.6]">
            On Mac, run{" "}
            <code className="text-[0.75rem]">
              bash ~/Downloads/hither.command
            </code>
            . The installer supplies a private runtime if needed.
          </p>
          <PlatformCommand
            command={setupCommands(origin).installCommand}
            windowsCommand={setupCommands(origin).windowsInstallCommand}
          />
        </CardContent>
      </Card>
    </section>
  );
}

type Guide = keyof typeof agentGuides;
export function GuidePane({ navigate }: { navigate: (pane: Pane) => void }) {
  const [guide, setGuide] = useState<Guide>("getting-started");
  const { origin } = useVisitor();
  return (
    <section>
      <PageTitle
        title="Guides"
        detail="Start with computer setup, or choose the guide you need."
      />
      <div className="narrow:grid-cols-1 grid grid-cols-[180px_minmax(0,1fr)] gap-5">
        <nav
          aria-label="Guide chapters"
          className="narrow:flex-row narrow:flex-wrap flex flex-col gap-1 self-start"
        >
          {Object.entries(agentGuides).map(([id, doc]) => (
            <button
              type="button"
              key={id}
              aria-current={id === guide ? "page" : undefined}
              className="text-muted-foreground aria-[current=page]:text-primary flex items-center gap-2 rounded-[5px] p-2.5 text-left text-[0.75rem] aria-[current=page]:bg-[var(--accent-soft)]"
              onClick={() => {
                setGuide(id as Guide);
              }}
            >
              <BookOpen size={16} />
              {doc.title}
            </button>
          ))}
        </nav>
        <Card asChild className="mb-[18px] min-w-0 gap-0 overflow-hidden py-0">
          <article>
            <CardContent className="min-w-0 p-7 max-md:p-5">
              <Markdown
                remarkPlugins={[remarkGfm]}
                components={guideMarkdown({
                  link: ({ href, children }) => (
                    <GuideLink
                      href={href}
                      change={setGuide}
                      navigate={navigate}
                    >
                      {children}
                    </GuideLink>
                  ),
                })}
              >
                {resolveDoc(agentGuides[guide].body, origin)}
              </Markdown>
              <a
                className={textLink}
                href={`/docs/${guide}.md`}
                target="_blank"
                rel="noreferrer"
              >
                View this chapter as Markdown
              </a>
            </CardContent>
          </article>
        </Card>
      </div>
    </section>
  );
}

const textLink = "text-primary underline underline-offset-3";

/** Guide Markdown in the dashboard's type scale. */
function guideMarkdown({ link }: { link: Components["a"] }): Components {
  return {
    h1: ({ children }) => (
      <h1 className="mb-[18px] text-[1.3125rem] leading-[1.25] max-md:text-[1.5rem]">
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mt-7 mb-3 font-sans text-[1rem] leading-[1.4] font-semibold">
        {typeof children === "string" ? guideHeading(children).label : children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="mb-2 text-[0.875rem] font-semibold">{children}</h3>
    ),
    p: ({ children }) => (
      <p className="text-muted-foreground mb-4 max-w-[76ch] text-[0.8125rem] leading-[1.7]">
        {children}
      </p>
    ),
    li: ({ children }) => (
      <li className="text-[0.8125rem] leading-[1.7]">{children}</li>
    ),
    ul: ({ children }) => <ul className="my-4 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-4 pl-5">{children}</ol>,
    pre: ({ children }) => (
      <pre className="bg-secondary my-5 rounded-[6px] border p-[18px] wrap-anywhere whitespace-pre-wrap">
        {children}
      </pre>
    ),
    code: ({ children }) => <code className="text-[0.75rem]">{children}</code>,
    a: link,
  };
}

function GuideLink({
  href,
  change,
  navigate,
  children,
}: {
  href?: string;
  change: (g: Guide) => void;
  navigate: (pane: Pane) => void;
  children: React.ReactNode;
}) {
  const pane = href?.match(/\/dashboard\?pane=(devices|agents|helper)/)?.[1];
  if (pane) {
    return (
      <button
        type="button"
        className={textLink}
        onClick={() => {
          navigate(pane as Pane);
        }}
      >
        {children}
      </button>
    );
  }
  const match = href?.match(/(?:^|\/)([a-z-]+)\.md(?:#[a-z0-9-]+)?$/)?.[1];
  if (match && match in agentGuides) {
    return (
      <button
        type="button"
        className={textLink}
        onClick={() => {
          change(match as Guide);
        }}
      >
        {children}
      </button>
    );
  }
  return (
    <a className={textLink} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
