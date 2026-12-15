import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { Actor } from "../agents/access";
import { database } from "../db/client";
import { connections, devices } from "../db/schema";
import { eventDescriptors, isEventName, parseEventArguments } from "./catalog";
import type { EventFilter, EventName } from "./catalog";
import { validateWebhookUrl } from "./egress";
import { parseWebhookSecret } from "./signing";

const eventMethodsWithName = new Set([
  "events/poll",
  "events/subscribe",
  "events/unsubscribe",
]);

const listParams = z
  .object({
    cursor: z.string().optional(),
  })
  .strict()
  .optional();

const pollParams = z
  .object({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().nullable().optional(),
    maxAgeMs: z.number().int().min(0).max(86_400_000).optional(),
    maxEvents: z.number().int().min(1).max(100).optional(),
  })
  .strict();

const subscribeParams = z
  .object({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    delivery: z
      .object({
        mode: z.string().optional(),
        url: z.string().max(2048),
        secret: z.string().max(512),
      })
      .strict(),
    cursor: z.string().nullable().optional(),
    maxAgeMs: z.number().int().min(0).max(86_400_000).optional(),
    ttlMs: z.number().int().min(1).nullable().optional(),
  })
  .strict();

const unsubscribeParams = z
  .object({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    delivery: z
      .object({
        mode: z.string().optional(),
        url: z.string().max(2048),
      })
      .strict(),
  })
  .strict();

function requireModernEnvelope(ctx: ServerContext): void {
  if (!ctx.mcpReq.envelope) {
    throw new ProtocolError(
      ProtocolErrorCode.MethodNotFound,
      "Method not found"
    );
  }
}

function parseEventNameAndFilter(
  name: string,
  args: unknown
): { name: EventName; filter: EventFilter; canonicalJson: string } {
  if (!isEventName(name)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Unknown event name: ${name}`
    );
  }
  const parsed = parseEventArguments(args);
  if (!parsed) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      "Invalid event filter arguments"
    );
  }
  return { name, filter: parsed.filter, canonicalJson: parsed.canonicalJson };
}

async function hasLiveConnection(env: Env, agentId: string): Promise<boolean> {
  const now = new Date();
  const row = await database(env)
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        eq(connections.agent_id, agentId),
        or(
          and(
            eq(connections.status, "pending"),
            gt(connections.setup_expires_at, now)
          ),
          and(
            eq(connections.status, "active"),
            or(
              isNull(connections.access_expires_at),
              gt(connections.access_expires_at, now)
            )
          )
        )
      )
    )
    .limit(1)
    .get();
  return row !== undefined;
}

async function verifyDeviceFilter(
  env: Env,
  agentId: string,
  deviceIds: string[] | undefined,
  allowEnded: boolean
): Promise<void> {
  if (!deviceIds?.length) {
    return;
  }
  const now = new Date();
  const rows = await database(env)
    .selectDistinct({ device_id: connections.device_id })
    .from(connections)
    .innerJoin(devices, eq(devices.id, connections.device_id))
    .where(
      and(
        eq(connections.agent_id, agentId),
        // One bound JSON array: D1 allows only 100 bound parameters, and a
        // filter may name 100 machines.
        sql`${connections.device_id} IN (SELECT value FROM json_each(${JSON.stringify(deviceIds)}))`,
        allowEnded
          ? undefined
          : and(
              isNull(devices.removed_at),
              eq(connections.status, "active"),
              or(
                isNull(connections.access_expires_at),
                gt(connections.access_expires_at, now)
              )
            )
      )
    )
    .all();
  const authorized = new Set(rows.map((row) => row.device_id));
  if (deviceIds.some((id) => !authorized.has(id))) {
    throw new ProtocolError(-32_024, "Device filter not authorized");
  }
}

async function validateSubscribeInput(
  env: Env,
  actor: Actor,
  publicOrigin: string,
  input: z.infer<typeof subscribeParams>
) {
  if (input.delivery.mode !== undefined && input.delivery.mode !== "webhook") {
    throw new ProtocolError(-32_026, "Unsupported delivery mode");
  }
  const { name, filter, canonicalJson } = parseEventNameAndFilter(
    input.name,
    input.arguments
  );
  if (!parseWebhookSecret(input.delivery.secret)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      "Webhook secret must be whsec_ followed by 24 to 64 base64 bytes"
    );
  }
  const checkedUrl = validateWebhookUrl(
    input.delivery.url,
    publicOrigin,
    env.HITHER_MCP_WEBHOOK_ALLOWED_HOSTS
  );
  if (!checkedUrl) {
    throw new ProtocolError(-32_027, "Webhook URL is not allowed", {
      reason: "egress_blocked",
    });
  }
  if (actor.kind !== "account") {
    throw new ProtocolError(
      -32_024,
      "Account required for webhook subscriptions"
    );
  }
  if (!(await hasLiveConnection(env, actor.agentId))) {
    throw new ProtocolError(
      -32_024,
      "An active or pending computer connection is required"
    );
  }
  await verifyDeviceFilter(
    env,
    actor.agentId,
    filter.deviceIds,
    name === "connection.changed"
  );
  return { name, filter, canonicalJson, checkedUrl };
}

export function registerEvents(
  server: McpServer,
  env: Env,
  actor: Actor,
  publicOrigin: string,
  authCheckedAt: number
): void {
  server.server.setRequestHandler(
    "events/list",
    { params: listParams },
    async (input, ctx) => {
      requireModernEnvelope(ctx);
      if (input?.cursor !== undefined) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "Invalid pagination cursor"
        );
      }
      const delivery =
        actor.kind === "account"
          ? (["poll", "webhook"] as const)
          : (["poll"] as const);
      return {
        events: eventDescriptors(delivery),
        ttlMs: 300_000,
        cacheScope: "private" as const,
      };
    }
  );

  server.server.setRequestHandler(
    "events/poll",
    { params: pollParams },
    async (input, ctx) => {
      requireModernEnvelope(ctx);
      const { name, filter } = parseEventNameAndFilter(
        input.name,
        input.arguments
      );
      await verifyDeviceFilter(
        env,
        actor.agentId,
        filter.deviceIds,
        name === "connection.changed"
      );
      const outcome = await env.AGENT_EVENTS.getByName(actor.agentId).poll({
        name,
        filter,
        cursor: input.cursor,
        maxAgeMs: input.maxAgeMs,
        maxEvents: input.maxEvents,
      });
      if (outcome.error || !outcome.result) {
        throw new ProtocolError(
          outcome.error?.code ?? ProtocolErrorCode.InternalError,
          outcome.error?.message ?? "Poll failed"
        );
      }
      return outcome.result;
    }
  );

  server.server.setRequestHandler(
    "events/subscribe",
    { params: subscribeParams },
    async (input, ctx) => {
      requireModernEnvelope(ctx);
      const { name, filter, canonicalJson, checkedUrl } =
        await validateSubscribeInput(env, actor, publicOrigin, input);
      const outcome = await env.AGENT_EVENTS.getByName(actor.agentId).subscribe(
        {
          agentId: actor.agentId,
          name,
          filter,
          canonicalArgsJson: canonicalJson,
          url: checkedUrl.url,
          urlHost: checkedUrl.host,
          secret: input.delivery.secret,
          origin: publicOrigin,
          authCheckedAt,
          cursor: input.cursor,
          maxAgeMs: input.maxAgeMs,
          ttlMs: input.ttlMs,
        }
      );
      if (outcome.error || !outcome.result) {
        throw new ProtocolError(
          outcome.error?.code ?? ProtocolErrorCode.InternalError,
          outcome.error?.message ?? "Subscribe failed",
          outcome.error?.data
        );
      }
      return outcome.result;
    }
  );

  server.server.setRequestHandler(
    "events/unsubscribe",
    { params: unsubscribeParams },
    async (input, ctx) => {
      requireModernEnvelope(ctx);
      if (
        input.delivery.mode !== undefined &&
        input.delivery.mode !== "webhook"
      ) {
        throw new ProtocolError(-32_026, "Unsupported delivery mode");
      }
      const { name, canonicalJson } = parseEventNameAndFilter(
        input.name,
        input.arguments
      );
      const parsedUrl = URL.parse(input.delivery.url);
      if (!parsedUrl) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "Invalid webhook URL"
        );
      }
      await env.AGENT_EVENTS.getByName(actor.agentId).unsubscribe({
        agentId: actor.agentId,
        name,
        canonicalArgsJson: canonicalJson,
        url: parsedUrl.toString(),
      });
      return {};
    }
  );
}

const rpcHeaderProbe = z.object({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.object({ name: z.string().optional() }).loose().optional(),
});

function mismatchErrorResponse(id: string | number | null): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32_020,
        message: "Mcp-Name header does not match params.name",
      },
    },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}

function checkMcpNameHeader(
  request: Request,
  rpc: z.infer<typeof rpcHeaderProbe>,
  legacy: boolean
): Response | null {
  const { method } = rpc;
  if (legacy || !method || !eventMethodsWithName.has(method)) {
    return null;
  }
  const headerName = request.headers.get("Mcp-Name");
  // Absent Mcp-Name is allowed on events/* for @ai-sdk/mcp and ChatGPT compat;
  // any provided Mcp-Name header must match params.name verbatim.
  if (headerName === null || headerName === (rpc.params?.name ?? null)) {
    return null;
  }
  return mismatchErrorResponse(rpc.id ?? null);
}

/**
 * Inspects a modern MCP JSON-RPC POST body at the HTTP boundary to enforce
 * Mcp-Name header parity (-32020 with HTTP 400) and detect events/* methods
 * that must skip D1 syncMcpAgent writes.
 */
export function inspectEventRequest(
  request: Request,
  body: unknown,
  legacy: boolean
): { method: string | null; mismatchResponse: Response | null } {
  const parsed = rpcHeaderProbe.safeParse(body);
  if (!parsed.success) {
    return { method: null, mismatchResponse: null };
  }
  return {
    method: parsed.data.method ?? null,
    mismatchResponse: checkMcpNameHeader(request, parsed.data, legacy),
  };
}
