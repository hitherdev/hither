import { createFileRoute } from "@tanstack/react-router";

import { oauthPage } from "../lib/oauth-page.server";

export const Route = createFileRoute("/oauth/authorize/resume")({
  server: {
    handlers: {
      GET: async ({ request, context }) =>
        await oauthPage(request, context.env, "resume"),
    },
  },
});
