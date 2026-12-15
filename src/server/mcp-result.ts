import type { CallToolResult } from "@modelcontextprotocol/server";

import { ApiError } from "../shared/api-error";
import { helperUpgradeNext } from "../shared/readiness";
import { cardData } from "./mcp-cards";
import { mediaContent } from "./media";

export async function toolResult(
  action: () => Promise<unknown>,
  env?: Env
): Promise<CallToolResult> {
  try {
    const result = await action();
    if (
      result &&
      typeof result === "object" &&
      "content" in result &&
      Array.isArray(result.content)
    ) {
      return result as CallToolResult;
    }
    const media = mediaContent(result);
    if (media) {
      return { content: media };
    }
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
      ...(env ? await optionalCardData(env, result) : {}),
    };
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error("mcp_tool_execution_error", error);
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error: "internal_error",
              status: 500,
              next: "Call jobs with action history to inspect activity before retrying work.",
            }),
          },
        ],
      };
    }
    const next = errorNextHint(error);
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: error.message,
            status: error.status,
            ...(next ? { next } : {}),
            ...error.details,
          }),
        },
      ],
    };
  }
}

const historyHintErrors = new Set([
  "outcome_unknown",
  "device_offline",
  "timeout",
]);

function errorNextHint(error: ApiError): string | undefined {
  if (error.message === "helper_upgrade_required") {
    return helperUpgradeNext;
  }
  if (error.status >= 500 || historyHintErrors.has(error.message)) {
    return "Call jobs with action history to inspect activity.";
  }
  return undefined;
}

async function optionalCardData(env: Env, result: unknown) {
  try {
    return await cardData(env, result);
  } catch (error) {
    console.warn("mcp_card_metadata_unavailable", error);
    return {};
  }
}
