import { Check, ChevronDown, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";

import { useVisitor } from "../lib/visitor";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

const assistants = [
  { name: "ChatGPT", url: "https://chatgpt.com/?q=" },
  { name: "Claude", url: "https://claude.ai/new?q=" },
  { name: "Grok", url: "https://grok.com/?q=" },
  { name: "Perplexity", url: "https://www.perplexity.ai/search?q=" },
];

const promptButton =
  "bg-primary text-primary-foreground inline-flex cursor-pointer items-center justify-center gap-2.5 font-semibold transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--accent)_86%,var(--ink))]";

/** One button that copies the setup line, with a menu to open it elsewhere. */
export function SetupPrompt({ id }: { id?: string }) {
  const { origin } = useVisitor();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const prompt = `Read ${origin}/skill.md and help me connect my computer.`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setState("copied");
      setTimeout(() => {
        setState("idle");
      }, 2500);
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="grid scroll-mt-6 justify-items-start gap-2.5" id={id}>
      <div className="shadow-card inline-flex rounded-[12px] max-sm:w-full">
        <button
          type="button"
          className={`${promptButton} rounded-l-[12px] px-6 py-3.5 whitespace-nowrap max-sm:flex-1 max-sm:gap-2 max-sm:px-3`}
          onClick={copy}
        >
          {state === "copied" ? <Check size={17} /> : <Copy size={17} />}
          {state === "copied"
            ? "Copied. Paste it into your agent."
            : "Copy the setup prompt"}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={`${promptButton} w-12 rounded-r-[12px] border-l border-l-[color-mix(in_srgb,var(--accent-ink)_25%,transparent)] data-[state=open]:bg-[color-mix(in_srgb,var(--accent)_86%,var(--ink))]`}
            aria-label="Open the setup prompt in an assistant"
          >
            <ChevronDown size={17} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Open in</DropdownMenuLabel>
            {assistants.map((assistant) => (
              <DropdownMenuItem key={assistant.name} asChild>
                <a
                  href={assistant.url + encodeURIComponent(prompt)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {assistant.name}
                  <ExternalLink className="ml-auto opacity-50" />
                </a>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p
        className="text-muted-foreground max-w-[32em] text-[0.875rem] wrap-anywhere"
        role="status"
      >
        {state === "failed"
          ? `Copying didn’t work here. Paste this into your assistant: ${prompt}`
          : "Paste it into your assistant. It sends back a link for your computer."}
      </p>
    </div>
  );
}
