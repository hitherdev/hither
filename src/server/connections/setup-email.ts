import { and, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import type { Actor } from "../agents/access";
import { liveIdentityFor } from "../agents/lifecycle";
import { track } from "../analytics/analytics";
import { database } from "../db/client";
import {
  agents,
  authUser,
  connections,
  connectionRequestLimits,
} from "../db/schema";
import { emailIgnoreLine, emailLayout, escapeEmailHtml } from "../email-layout";
import { hash } from "../http";

export const setupEmailInput = z
  .object({
    setupUrl: z.url().max(4096),
    email: z.email().max(254).optional(),
  })
  .strict();

export function setupEmailAccount(env: Env, actor: Actor) {
  return database(env)
    .select({
      id: sql<string>`${agents.id}`.as("agent_id"),
      name: agents.name,
      email: authUser.email,
    })
    .from(agents)
    .innerJoin(authUser, eq(authUser.id, agents.account_id))
    .where(
      and(
        eq(agents.id, actor.agentId),
        eq(agents.kind, "account"),
        liveIdentityFor(env)
      )
    )
    .limit(1);
}

export function setupEmailOffer(account: { email: string } | undefined) {
  if (!account) {
    return {};
  }
  return {
    email: {
      defaultRecipient: account.email,
      next: `Ask the person whether to email this setup link to ${account.email} (or another address they give) so they can open it on the computer they're setting up. Call devices action email only after they say yes; if they decline or don't answer, don't send it.`,
    },
  };
}

async function setupEmailDetails(env: Env, actor: Actor, input: unknown) {
  const parsed = setupEmailInput.safeParse(input);
  const key = parsed.success
    ? new URLSearchParams(new URL(parsed.data.setupUrl).hash.slice(1)).get(
        "key"
      )
    : null;
  const db = database(env);
  const accountQuery = setupEmailAccount(env, actor);
  const [accounts, matches = []] = key
    ? await db.batch([
        accountQuery,
        db
          .select({
            id: connections.id,
            expiresAt: connections.setup_expires_at,
          })
          .from(connections)
          .where(
            and(
              eq(connections.setup_key_hash, await hash(key)),
              eq(connections.agent_id, actor.agentId),
              eq(connections.status, "pending"),
              gt(connections.setup_expires_at, new Date())
            )
          )
          .limit(1),
      ])
    : [await accountQuery];
  const account = accounts.at(0);
  if (!account) {
    throw new ApiError("email_requires_account", 403);
  }
  if (!parsed.success) {
    throw new ApiError("invalid_setup_email", 400);
  }
  const connection = matches.at(0);
  if (!key || !connection) {
    throw new ApiError("connection_not_found", 404);
  }
  return { account, connection, key, email: parsed.data.email };
}

export async function sendSetupEmail(
  env: Env,
  actor: Actor,
  origin: string,
  input: unknown
) {
  const { account, connection, key, email } = await setupEmailDetails(
    env,
    actor,
    input
  );
  if (!env.EMAIL || !env.SETUP_EMAIL_FROM) {
    throw new ApiError("email_unavailable", 503);
  }
  const recipient = (email ?? account.email).toLowerCase();
  await limitSetupEmail(env, connection.id!, account.id, recipient);
  const expiresAt = connection.expiresAt!.getTime();
  const message = setupEmailContent(
    account.name,
    `${origin}/setup#key=${encodeURIComponent(key)}`,
    expiresAt
  );
  try {
    await env.EMAIL.send({
      from: env.SETUP_EMAIL_FROM,
      to: recipient,
      ...message,
    });
  } catch (error_) {
    const error = new ApiError("setup_email_failed", 502);
    error.cause = error_;
    throw error;
  }
  track(env, [
    {
      purpose: "connection",
      id: connection.id!,
      data: {
        event: "setup_link_emailed",
        recipient:
          recipient === account.email.toLowerCase() ? "account" : "custom",
      },
    },
  ]);
  return { sent: true, recipient, expiresAt };
}

export async function limitSetupEmail(
  env: Env,
  connectionId: string,
  agentId: string,
  recipient: string
) {
  const now = Date.now();
  const hour = Math.floor(now / 3_600_000);
  const day = Math.floor(now / 86_400_000);
  const limits: [string, number][] = [
    [`request:${connectionId}`, 3],
    [`agent:${hour}:${agentId}`, 10],
    [`recipient:${day}:${await hash(recipient.toLowerCase())}`, 5],
    [`global:${hour}`, 500],
  ];
  for (const [key, cap] of limits) {
    const row = await database(env)
      .insert(connectionRequestLimits)
      .values({
        key: `setup-email:${key}`,
        count: 1,
        expires_at: new Date(now + 172_800_000),
      })
      .onConflictDoUpdate({
        target: connectionRequestLimits.key,
        set: { count: sql`${connectionRequestLimits.count}+1` },
        setWhere: lt(connectionRequestLimits.count, cap),
      })
      .returning({ count: connectionRequestLimits.count })
      .get();
    if (!row) {
      throw new ApiError("setup_email_limited", 429);
    }
  }
}

function setupEmailContent(name: string, url: string, expiresAt: number) {
  const date = new Date(expiresAt);
  const time = `${date.toISOString().slice(11, 16)} UTC, ${date.getUTCDate()} ${new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(date)} ${date.getUTCFullYear()}`;
  const heading = "Set up your computer";
  const request = `${name} is asking to use one of your computers. Open the setup page on the computer you want it to use. Nothing is shared until you approve there.`;
  const identity = "The agent chose this name. Hither hasn't verified it.";
  const expiry = `The link works until ${time}.`;
  const link = escapeEmailHtml(url);
  return {
    subject: `Connect your computer to ${name}`,
    text: [heading, request, identity, url, expiry, emailIgnoreLine].join(
      "\n\n"
    ),
    html: emailLayout({
      heading,
      expiry,
      contentHtml: `<p style="margin:0 0 8px;">${escapeEmailHtml(request)}</p>
          <p class="email-muted" style="margin:0 0 20px;color:#4F584A;font-size:14px;">${escapeEmailHtml(identity)}</p>
          <table role="presentation" cellspacing="0" cellpadding="0"><tr>
            <td align="center" bgcolor="#426B4A" style="background-color:#426B4A;border-radius:8px;mso-padding-alt:13px 22px;">
              <a href="${link}" style="display:inline-block;padding:13px 22px;mso-padding-alt:0;color:#FFFCF3;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;line-height:22px;text-decoration:none;">Open setup page</a>
            </td>
          </tr></table>
          <p style="margin:14px 0 0;font-size:14px;word-break:break-all;"><a class="email-link" href="${link}" style="color:#426B4A;">${link}</a></p>`,
    }),
  };
}
