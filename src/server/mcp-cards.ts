import {
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { parseCallId, transferHandle } from "../shared/handle";
import { objectKey } from "./bulk/status";
import { cardHtml } from "./card-html";
import { database } from "./db/client";
import { connections, devices } from "./db/schema";

// MCP Apps binds a card to a whole tool, and hosts draw a frame for every call
// even when the card has nothing to show. Only tools whose results usually
// carry a connection, transfer or job get one; other tools' calls that become
// jobs show the card when the agent calls jobs.
const toolCards: Record<string, string> = {
  devices: "connect",
  transfer: "download",
  jobs: "pending",
};
export function cardMeta(tool: string) {
  const card = toolCards[tool];
  return card ? { ui: { resourceUri: `ui://hither/${card}.html` } } : undefined;
}
export function registerCards(server: McpServer) {
  for (const [name, text] of Object.entries(cardHtml)) {
    const uri = `ui://hither/${name}.html`;
    registerAppResource(server, name, uri, {}, async () => ({
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text,
          _meta: {
            ui: {
              csp: { connectDomains: [], resourceDomains: [] },
              permissions: { clipboardWrite: {} },
            },
          },
        },
      ],
    }));
  }
}

// Called only after the tool has authorized and produced this transfer result.
async function downloadCardData(env: Env, value: unknown) {
  const parsed = z
    .object({
      result: z
        .object({ downloadUrl: z.url(), transferId: transferHandle })
        .loose(),
    })
    .safeParse(value);
  if (!parsed.success) {
    return {};
  }
  const object = await env.BULK.head(objectKey(parsed.data.result.transferId));
  return { _meta: { hither: object?.customMetadata ?? {} } };
}

// The tool has already authorized this connection; keep presentation data out of its original text.
export async function cardData(env: Env, value: unknown) {
  const job = z.object({ jobId: z.string() }).safeParse(value);
  const handle = job.success ? parseCallId(job.data.jobId) : null;
  if (job.success && handle) {
    const grant = await env.DEVICES.getByName(handle.deviceId).jobConnection(
      job.data.jobId
    );
    const row = grant
      ? await database(env)
          .select({
            permissions: connections.permissions,
            deviceName: devices.name,
          })
          .from(connections)
          .innerJoin(devices, eq(devices.id, connections.device_id))
          .where(eq(connections.id, grant))
          .get()
      : undefined;
    return row ? { _meta: { hither: row } } : {};
  }
  const parsed = z.object({ connectionId: z.uuid() }).safeParse(value);
  if (!parsed.success) {
    return await downloadCardData(env, value);
  }
  const row = await database(env)
    .select({
      status: connections.status,
      permissions: connections.permissions,
    })
    .from(connections)
    .where(eq(connections.id, parsed.data.connectionId))
    .get();
  if (!row) {
    return {};
  }
  return {
    _meta: {
      hither: {
        permissions: row.permissions,
      },
    },
  };
}
