import { connectionPrompt } from "../lib/mcp-apps";
import { SetupMessage } from "./connection-setup";
import { McpCopyAction } from "./mcp-install-action";
import { finePrint, proseLink } from "./site-chrome";
import { Button } from "./ui/button";

/** Shown when someone opens a setup page without the link from an agent. */
export function NoLink() {
  return (
    <SetupMessage
      title="There’s nothing to connect yet."
      detail="Add Hither to your AI app first, then ask it to connect your machine. It will send you a link that opens here."
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <Button asChild size="site">
          <a href="/">Connect an AI</a>
        </Button>
        <McpCopyAction
          label="Copy connection message"
          value={connectionPrompt}
        />
      </div>
      <p className={finePrint}>
        Already set up?{" "}
        <a className={proseLink} href="/dashboard">
          Open your dashboard
        </a>
        .
      </p>
    </SetupMessage>
  );
}
