import type * as PageTree from "fumadocs-core/page-tree";
import type { TOCItemType } from "fumadocs-core/toc";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import {
  DocsBody,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { RootProvider } from "fumadocs-ui/provider/tanstack";
import { Bot, FileText } from "lucide-react";
import type { ReactNode } from "react";
import type { Components } from "react-markdown";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  agentGuides,
  guideHeading,
  guidePath,
  isGuideName,
  resolveDoc,
} from "../lib/agent-docs";
import type { GuideName } from "../lib/agent-docs";
import { useVisitor } from "../lib/visitor";
import { BrushMark } from "./brand";
import { AppDirectory, splitAppTable } from "./docs-apps";

const sections: [string, string][] = [
  ["start", "Start here"],
  ["agents", "For agents"],
  ["help", "Help"],
  ["optional", "More"],
];

const tree: PageTree.Root = {
  name: "Docs",
  children: [
    ...sections.flatMap(([section, name]): PageTree.Node[] => [
      { type: "separator", name },
      ...Object.entries(agentGuides)
        .filter(([, guide]) => guide.section === section)
        .map(([key, guide]) => ({
          type: "page" as const,
          name: guide.title,
          url: guidePath(key as GuideName),
        })),
    ]),
    { type: "separator", name: "Agent files" },
    {
      type: "page",
      name: "skill.md",
      url: "/skill.md",
      external: true,
      icon: <Bot />,
    },
    {
      type: "page",
      name: "llms.txt",
      url: "/llms.txt",
      external: true,
      icon: <FileText />,
    },
  ],
};

/**
 * The HTML page drops the Markdown's first heading and its index line: the
 * layout shows the title, and the sidebar replaces the index.
 */
function pageBody(body: string) {
  return body
    .replace(/^> Index of all guides:.*\n+/, "")
    .replace(/^# .+\n+/, "");
}

function tableOfContents(body: string): TOCItemType[] {
  const withoutCode = body.replaceAll(/^```[\s\S]*?^```/gm, "");
  return [...withoutCode.matchAll(/^(#{2,3}) (.+)$/gm)].flatMap(
    ([, hashes, text]) => {
      if (!hashes || !text) {
        return [];
      }
      const { id, label } = guideHeading(text);
      return [
        {
          title: label.replaceAll("`", ""),
          url: `#${id}`,
          depth: hashes.length,
        },
      ];
    }
  );
}

/** Text of a rendered heading, for its anchor id. */
function nodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join("");
  }
  return "";
}

/** Turns a relative guide link, with or without a section, into its page URL. */
function docLink(href: string | undefined) {
  const [, name, section = ""] =
    href?.match(/^(?:references\/)?([a-z-]+)\.md(#[a-z0-9-]+)?$/) ?? [];
  return isGuideName(name) ? guidePath(name) + section : href;
}

function heading(Tag: "h2" | "h3"): Components["h2"] {
  const Heading = defaultMdxComponents[Tag];
  return function GuideHeading({ children }) {
    const { id, label } = guideHeading(nodeText(children));
    return (
      <Heading id={id}>
        {typeof children === "string" ? label : children}
      </Heading>
    );
  };
}

const markdownComponents: Components = {
  ...(defaultMdxComponents as Components),
  h2: heading("h2"),
  h3: heading("h3"),
  a: ({ href, children }) => {
    const Link = defaultMdxComponents.a;
    return <Link href={docLink(href)}>{children}</Link>;
  },
};

function GuideMarkdown({ children }: { children: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {children}
    </Markdown>
  );
}

function GuideBody({ guide, body }: { guide: GuideName; body: string }) {
  const directory = guide === "apps" ? splitAppTable(body) : null;
  if (!directory) {
    return <GuideMarkdown>{body}</GuideMarkdown>;
  }
  return (
    <>
      <GuideMarkdown>{directory.before}</GuideMarkdown>
      <AppDirectory apps={directory.apps} />
      <GuideMarkdown>{directory.after}</GuideMarkdown>
    </>
  );
}

export function DocsGuide({ guide }: { guide: GuideName }) {
  const { origin } = useVisitor();
  const body = pageBody(resolveDoc(agentGuides[guide].body, origin));
  const markdownUrl = `/docs/${guide}.md`;
  return (
    <RootProvider
      theme={{ enabled: false }}
      search={{ options: { api: "/docs-search" } }}
    >
      <div className="hither-docs">
        <DocsLayout
          tree={tree}
          nav={{
            title: (
              <>
                <BrushMark size={22} />
                <span>Hither docs</span>
              </>
            ),
            url: "/",
          }}
          links={[{ text: "Dashboard", url: "/dashboard" }]}
          themeSwitch={{ enabled: false }}
        >
          <DocsPage toc={tableOfContents(body)} breadcrumb={{ enabled: false }}>
            <DocsTitle>{agentGuides[guide].title}</DocsTitle>
            <div className="-mt-2 flex gap-2">
              <MarkdownCopyButton markdownUrl={markdownUrl} />
              <ViewOptionsPopover markdownUrl={markdownUrl} />
            </div>
            <DocsBody>
              <GuideBody guide={guide} body={body} />
            </DocsBody>
          </DocsPage>
        </DocsLayout>
      </div>
    </RootProvider>
  );
}
