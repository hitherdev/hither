import { createFileRoute } from "@tanstack/react-router";

import { claimPage } from "../lib/claim-page.server";

export const Route = createFileRoute("/claim")({
  server: {
    handlers: {
      GET: async ({ request, context }) =>
        await claimPage(request, context.env),
    },
  },
});
