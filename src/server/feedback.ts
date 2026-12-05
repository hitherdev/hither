import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../shared/api-error";
import type { Actor } from "./agents/access";
import { listCalls } from "./calls";
import { database } from "./db/client";
import { agents, connections, devices, feedbackAdmissions } from "./db/schema";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const hourlyLimit = 30;

export const reportInput = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe("Short title for the issue."),
    details: z
      .string()
      .trim()
      .min(1)
      .max(3000)
      .describe(
        "What you tried, expected and saw. Omit private data, commands, paths and credentials."
      ),
    deviceId: z
      .uuid()
      .optional()
      .describe("Computer involved, if known, for helper diagnostics."),
  })
  .strict();

type Report = z.infer<typeof reportInput>;

export async function cleanupFeedback(env: Env) {
  await database(env)
    .delete(feedbackAdmissions)
    .where(lt(feedbackAdmissions.created_at, Date.now() - day));
}

async function admitReport(env: Env, actor: Actor) {
  const now = Date.now();
  const dailyLimit = actor.kind === "account" ? 5 : 2;
  // A single write checks both caps and admits the attempt before calling GitHub.
  const result = await database(env).run(sql`
    INSERT INTO ${feedbackAdmissions} (agent_id, created_at)
    SELECT ${actor.agentId}, ${now}
    WHERE (SELECT COUNT(*) FROM ${feedbackAdmissions}
           WHERE agent_id = ${actor.agentId} AND created_at > ${now - day}) < ${dailyLimit}
      AND (SELECT COUNT(*) FROM ${feedbackAdmissions}
           WHERE created_at > ${now - hour}) < ${hourlyLimit}
  `);
  if (!result.meta.changes) {
    throw new ApiError("feedback_rate_limited", 429, {
      next: "The report limit has been reached. Try again later.",
    });
  }
}

function scrub(text: string) {
  return text
    .replaceAll(
      /\b(?:hither_(?:at|rt)_|github_pat_|gh[pousr]_)[\w.=-]+/gi,
      "[redacted]"
    )
    .replaceAll(
      /(?:https?:\/\/[^\s<>"')]+)?\/(?:setup|claim)(?:[#?]|%23|%3f)[^\s<>"')]+/gi,
      "[redacted link]"
    )
    .replaceAll(/#key=[^\s<>"')]+/gi, "[redacted key]");
}

function diagnosticComputer(env: Env, actor: Actor, deviceId: string) {
  return database(env)
    .select({ protocol: devices.protocol })
    .from(devices)
    .innerJoin(connections, eq(connections.device_id, devices.id))
    .where(
      and(
        eq(devices.id, deviceId),
        isNull(devices.removed_at),
        eq(connections.agent_id, actor.agentId),
        eq(connections.status, "active"),
        or(
          isNull(connections.access_expires_at),
          gt(connections.access_expires_at, new Date())
        )
      )
    )
    .limit(1);
}

async function computerDiagnostics(
  env: Env,
  actor: Actor,
  deviceId: string,
  protocol: number | null
) {
  const calls = await listCalls(
    env,
    [{ device_id: deviceId }],
    actor.agentId,
    20
  );
  const failures = calls
    .filter(
      ({ id, status }) =>
        z.uuid().safeParse(id).success &&
        /^[a-z][a-z0-9_]{0,63}$/.test(status) &&
        ![
          "pending",
          "queued",
          "running",
          "waiting_on_person",
          "completed",
        ].includes(status)
    )
    .slice(0, 5)
    .map(({ id, status }) => `  ${status} (${id})`);
  return [`Helper protocol: ${protocol}`, ...failures];
}

async function diagnostics(env: Env, actor: Actor, deviceId?: string) {
  const db = database(env);
  const clientQuery = db
    .select({ name: agents.client_name, version: agents.client_version })
    .from(agents)
    .where(eq(agents.id, actor.agentId))
    .limit(1);
  const [clients, computers = []] = deviceId
    ? await db.batch([clientQuery, diagnosticComputer(env, actor, deviceId)])
    : [await clientQuery];
  const client = clients.at(0);
  const computer = computers.at(0);
  return [
    `Agent: ${actor.kind === "account" ? "account" : "anonymous"}`,
    ...(client?.name
      ? [`Client: ${client.name}${client.version ? ` ${client.version}` : ""}`]
      : []),
    ...(deviceId && computer
      ? await computerDiagnostics(env, actor, deviceId, computer.protocol)
      : []),
  ].join("\n");
}

async function createIssue(token: string, title: string, body: string) {
  try {
    return await fetch(
      "https://api.github.com/repos/KohliNaman/hither-private/issues",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "hither-feedback",
        },
        body: JSON.stringify({ title, body, labels: ["agent-report"] }),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      }
    );
  } catch {
    throw new ApiError("feedback_outcome_unknown", 502, {
      next: "GitHub may have received the report. Do not send it again automatically.",
    });
  }
}

export async function reportFeedback(env: Env, actor: Actor, input: Report) {
  if (!env.FEEDBACK_GITHUB_TOKEN) {
    throw new ApiError("feedback_unavailable", 503, {
      next: "Feedback reporting is unavailable. Tell the person what went wrong.",
    });
  }
  await admitReport(env, actor);
  const reference = crypto.randomUUID();
  const context = await diagnostics(env, actor, input.deviceId);
  const title = `[Hither feedback] ${scrub(input.summary).replaceAll(/\s+/g, " ").replaceAll("@", "＠")}`;
  // Indent user input as code so Markdown, mentions and issue links stay literal.
  const body = `Report reference: ${reference}\n\n${scrub(
    `${input.details}\n\n${context}`
  )
    .split(/\r\n?|\n/)
    .map((line) => `    ${line}`)
    .join("\n")}`;
  const response = await createIssue(env.FEEDBACK_GITHUB_TOKEN, title, body);
  await response.body?.cancel().catch(() => {});
  if (response.status >= 500) {
    throw new ApiError("feedback_outcome_unknown", 502, {
      next: "GitHub may have received the report. Do not send it again automatically.",
    });
  }
  if (response.status !== 201) {
    console.warn("feedback_github_rejected", response.status);
    throw new ApiError("feedback_unavailable", 503, {
      next: "GitHub rejected the report. Tell the person it was not filed.",
    });
  }
  return { status: "filed", reference };
}
