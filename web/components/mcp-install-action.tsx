import { ArrowUpRight, Copy } from "lucide-react";

import type { AppSelection } from "../../src/shared/product-events";
import type { Handoff } from "../lib/mcp-apps";
import { followHandoff, startHandoff } from "./handoff-toast";
import { Button } from "./ui/button";

type Variant = "default" | "outline" | "link";

/** Toasts what was copied and where it goes, then opens the app's setup (see `followHandoff`). */
export function McpHandoffAction({
  label,
  handoff,
  variant = "outline",
}: {
  label: string;
  handoff: Handoff;
  variant?: Variant;
}) {
  if (handoff.href === undefined) {
    return (
      <Button
        type="button"
        variant={variant}
        size="site"
        onClick={() => {
          void startHandoff(handoff);
        }}
      >
        <Copy aria-hidden="true" />
        {label}
      </Button>
    );
  }
  return (
    <Button asChild variant={variant} size="site">
      <a
        href={handoff.href}
        target="_blank"
        rel="noopener"
        onClick={(event) => {
          followHandoff(event, handoff);
        }}
      >
        {label}
        <ArrowUpRight aria-hidden="true" />
      </a>
    </Button>
  );
}

/** "Copy setup message" copies `value` and toasts "Setup message copied". */
export function McpCopyAction({
  label,
  value,
  variant = "outline",
  selection,
}: {
  label: string;
  value: string;
  variant?: Variant;
  selection?: AppSelection;
}) {
  const thing = label.replace(/^Copy /, "");
  const title = `${thing.charAt(0).toUpperCase()}${thing.slice(1)} copied`;
  return (
    <McpHandoffAction
      label={label}
      variant={variant}
      handoff={{ copy: value, message: `${title}.`, selection }}
    />
  );
}
