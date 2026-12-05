import { createFileRoute } from "@tanstack/react-router";

import { confirmClaim } from "../lib/claim-confirm.server";

export const Route = createFileRoute("/api/agent-claims/confirm")({
  server: {
    handlers: {
      POST: async ({ request, context }) =>
        await confirmClaim(request, context.env),
    },
  },
});
