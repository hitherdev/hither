import { createFileRoute } from "@tanstack/react-router";

import { ConnectionShell, SetupMessage } from "../components/connection-setup";

export const Route = createFileRoute("/connect")({ component: Page });
function Page() {
  return (
    <ConnectionShell>
      <SetupMessage
        title="Ask your agent for a new setup link."
        detail="Open the setup link from your agent, then approve on the computer."
      />
    </ConnectionShell>
  );
}
