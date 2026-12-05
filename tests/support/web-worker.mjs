import web from "../../web/server.ts";
import "./stub-turnstile.mjs";

export { DeviceConnection, AgentEvents } from "../../web/server.ts";

const messages = [];
export default {
  ...web,
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === "/__test/setup-emails") {
      if (
        request.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`
      ) {
        return new Response(null, { status: 403 });
      }
      return Response.json(messages);
    }
    return await web.fetch(
      request,
      {
        ...env,
        EMAIL: {
          send: async (message) => {
            messages.push(message);
            return { messageId: crypto.randomUUID() };
          },
        },
      },
      ctx
    );
  },
};
