import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { appSelection } from "../../lib/mcp-apps";
import { ConnectAiMenu } from "../ai-picker";
import { startHandoff } from "../handoff-toast";
import { LandingArt } from "./landing-art";

type SnippetId = "prompt" | "claude" | "codex" | "mcp";

const snippetTabs: { id: SnippetId; label: string }[] = [
  { id: "prompt", label: "Prompt" },
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "mcp", label: "mcp.json" },
];

function buildSnippets(origin: string): Record<SnippetId, string> {
  const mcpUrl = `${origin}/mcp`;
  return {
    prompt: `Set up Hither using ${origin}/skill.md.\nInstall the MCP server yourself, ask me to sign in when needed, and give me the approval link for my machine.`,
    claude: `claude mcp add --scope user --transport http hither ${mcpUrl}\n\n# Then sign in once inside Claude Code:\n/mcp`,
    codex: `codex mcp add hither --url ${mcpUrl}\n\n# Or install the plugin:\ncodex plugin marketplace add hitherdev/hither\ncodex plugin add hither@hither\ncodex mcp login hither`,
    mcp: `{\n  "mcpServers": {\n    "hither": {\n      "url": "${mcpUrl}"\n    }\n  }\n}`,
  };
}

export function SetupStrip({ origin }: { origin: string }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tab, setTab] = useState<SnippetId>("prompt");
  const [copied, setCopied] = useState(false);
  const snippets = buildSnippets(origin);
  const code = snippets[tab];

  const handleCopy = () => {
    void startHandoff({
      copy: code,
      message: "Setup snippet copied.",
      selection: appSelection("Other", "landing", "copy_setup"),
    });
    setCopied(true);
    window.setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  return (
    <section
      id="start"
      className="landing-inner landing-bottom-cta scroll-mt-6"
      aria-labelledby="start-title"
    >
      <div>
        <div className="landing-cta-heading-row">
          <h2 id="start-title" className="landing-section-head mb-3">
            Try it for 24 hours without an account.
          </h2>
          <LandingArt
            src="/art/gouache/postcard-seal.webp"
            width={400}
            height={242}
            className="landing-cta-postcard"
          />
        </div>
        <p className="text-muted-foreground mb-5 text-sm leading-relaxed">
          Pick your AI app to add Hither in one click, or copy a setup snippet
          for a coding agent. It gives you a link to approve on your machine.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <ConnectAiMenu
            origin={origin}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            triggerAriaLabel="Choose your AI app to get started"
          />
          <a href="/docs/apps" className="landing-btn-outline">
            Setup guides
          </a>
        </div>
      </div>

      <div className="landing-code-panel">
        <div className="landing-code-bar">
          <div className="flex items-center gap-1" role="tablist">
            {snippetTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                data-active={tab === item.id}
                className="landing-code-tab"
                onClick={() => {
                  setTab(item.id);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="landing-copy-chip"
            onClick={handleCopy}
          >
            {copied ? (
              <Check className="size-3" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
        <pre className="landing-code-body">{code}</pre>
      </div>
    </section>
  );
}
