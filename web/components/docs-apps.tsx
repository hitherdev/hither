import {
  ChevronRight,
  Code,
  LogIn,
  MessagesSquare,
  Plug,
  Plus,
  SquareTerminal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Fragment } from "react";

import { Dither } from "./brand";

interface App {
  name: string;
  anchor: string;
  kind: string;
  add: string;
  signIn: string;
}

/**
 * The apps guide keeps its index as a Markdown table, because agents read
 * that file. On the HTML page the table becomes this directory; the guide's
 * text before and after it renders as usual.
 */
export function splitAppTable(body: string) {
  const match = /^\| App \| Kind \|.*\n\| ---.*\n((?:\|.*\n)+)/m.exec(body);
  const tableBody = match?.[1];
  if (!match || !tableBody) {
    return null;
  }
  const apps = tableBody
    .trim()
    .split("\n")
    .map(parseRow)
    .filter((app): app is App => app !== null);
  return {
    before: body.slice(0, match.index),
    apps,
    after: body.slice(match.index + match[0].length),
  };
}

function parseRow(row: string): App | null {
  const cells = row
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
  const [first = "", kind, add, signIn] = cells;
  const link = /^\[(.+)\]\(#([a-z0-9-]+)\)$/.exec(first);
  const name = link?.[1];
  const anchor = link?.[2];
  if (!name || !anchor || !kind || !add || !signIn) {
    return null;
  }
  return { name, anchor, kind, add, signIn };
}

const cardRow =
  "text-foreground grid grid-cols-[14px_1fr] items-start gap-2 text-[0.8125rem] leading-[1.5]";
const cardIcon = "text-muted-foreground mt-[3px]";

const groups: { kind: string; title: string; icon: LucideIcon }[] = [
  { kind: "Chat", title: "Chat apps", icon: MessagesSquare },
  { kind: "Coding agent", title: "Coding agents", icon: SquareTerminal },
  { kind: "Editor", title: "Editors", icon: Code },
  { kind: "Any", title: "Anything else", icon: Plug },
];

/** Backticked spans in a table cell, as inline code. */
function CellText({ text }: { text: string }) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    part.startsWith("`") ? (
      <code
        key={index}
        className="bg-paper rounded-[5px] border px-[5px] py-px font-mono text-[0.75rem] whitespace-nowrap"
      >
        {part.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    )
  );
}

export function AppDirectory({ apps }: { apps: App[] }) {
  return (
    <section
      className="not-prose bg-secondary relative isolate mt-7 mb-2 grid gap-[22px] overflow-hidden rounded-[14px] border p-[22px] max-[480px]:-mx-1 max-[480px]:p-4"
      aria-label="Choose your app"
    >
      <Dither
        art="card-ferns"
        align="right"
        className="pointer-events-none absolute top-0 right-0 -z-1 h-40 w-[46%] opacity-22"
      />
      {groups.map(({ kind, title, icon: Icon }) => {
        const members = apps.filter((app) => app.kind === kind);
        if (!members.length) {
          return null;
        }
        return (
          <div key={kind}>
            <p className="text-foreground mb-2.5 flex items-center gap-2.5 text-[0.875rem] font-semibold">
              <span className="text-primary grid size-7 place-items-center rounded-[8px] bg-[var(--accent-soft)]">
                <Icon size={16} strokeWidth={2} aria-hidden="true" />
              </span>
              {title}
            </p>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5">
              {members.map((app) => (
                <li key={app.anchor}>
                  <a
                    className="group/card bg-card text-foreground hover:border-primary grid h-full content-start gap-1.5 rounded-[10px] border px-3.5 py-3 transition-[border-color] duration-120 focus-visible:outline-offset-2"
                    href={`#${app.anchor}`}
                  >
                    <span className="flex items-center justify-between text-[0.9375rem] leading-[1.3] font-semibold">
                      {app.name}
                      <ChevronRight
                        size={16}
                        aria-hidden="true"
                        className="text-muted-foreground group-hover/card:text-primary transition-[color,translate] duration-120 group-hover/card:translate-x-0.5"
                      />
                    </span>
                    <span className={cardRow}>
                      <Plus size={14} aria-hidden="true" className={cardIcon} />
                      <span>
                        <span className="sr-only">Add it with </span>
                        <CellText text={app.add} />
                      </span>
                    </span>
                    <span className={cardRow}>
                      <LogIn
                        size={14}
                        aria-hidden="true"
                        className={cardIcon}
                      />
                      <span>
                        <span className="sr-only">Sign in with </span>
                        <CellText text={app.signIn} />
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
