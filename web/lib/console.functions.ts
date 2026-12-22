import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import {
  consoleActivity,
  consoleSnapshot,
} from "../../src/server/console/console";
import { createAuth, authConfigured } from "./auth.server";

async function consoleAccount(env: Env) {
  const configured = authConfigured(env);
  const session = configured
    ? await createAuth(env).api.getSession({ headers: getRequest().headers })
    : null;
  return {
    user: session
      ? {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email,
        }
      : null,
    configured,
    googleEnabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    otpEnabled: Boolean(env.EMAIL && env.EMAIL_FROM),
  };
}

export const loadConsoleAccount = createServerFn({ method: "GET" }).handler(
  async ({ context: { env } }) => await consoleAccount(env)
);

export const loadDashboard = createServerFn({ method: "GET" })
  .validator(z.object({ snapshot: z.boolean(), activity: z.boolean() }))
  .handler(async ({ context: { env }, data: include }) => {
    const account = await consoleAccount(env);
    const { user } = account;
    // The client retries through the console endpoints if either fails.
    const [snapshot, activity] = await Promise.all([
      include.snapshot && user
        ? consoleSnapshot(env, user.id).catch(() => null)
        : null,
      include.snapshot && include.activity && user
        ? consoleActivity(env, user.id).catch(() => null)
        : null,
    ]);
    return { account, snapshot, activity };
  });
