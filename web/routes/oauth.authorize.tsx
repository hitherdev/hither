import { createFileRoute } from "@tanstack/react-router";

import { oauthPage } from "../lib/oauth-page.server";

export const Route = createFileRoute("/oauth/authorize")({
  server: {
    handlers: {
      GET: async ({ request, context }) =>
        await oauthPage(request, context.env),
      POST: async ({ request, context }) =>
        await oauthPage(request, context.env),
    },
  },
});
