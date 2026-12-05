import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

const declaredCapabilities = z.record(z.string(), z.unknown());

/** Only this request's declaration counts; initialization is not request state. */
export function requestingClientCapabilities(
  context: ServerContext
): Record<string, unknown> | null {
  const envelope: unknown = context.mcpReq.envelope;
  const parsed = z
    .object({
      "io.modelcontextprotocol/clientCapabilities": declaredCapabilities,
    })
    .safeParse(envelope);
  return parsed.success
    ? parsed.data["io.modelcontextprotocol/clientCapabilities"]
    : null;
}
