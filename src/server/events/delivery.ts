import { z } from "zod";

import { validateWebhookUrl } from "./egress";
import {
  randomId,
  signWebhookPayload,
  timingSafeEqualStrings,
} from "./signing";

export type FailureCategory =
  | "egress_blocked"
  | "http_redirect"
  | "http_4xx"
  | "http_5xx"
  | "timeout"
  | "network_error"
  | "verification_failed"
  | "rate_limited";

export interface DeliveryResult {
  ok: boolean;
  status?: number;
  category?: FailureCategory;
}

const fetchTimeoutMs = 10_000;
const maxVerificationBytes = 8192;

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function classifyStatus(status: number): DeliveryResult {
  if (status >= 200 && status < 300) {
    return { ok: true, status };
  }
  if (status >= 300 && status < 400) {
    return { ok: false, status, category: "http_redirect" };
  }
  if (status >= 400 && status < 500) {
    return { ok: false, status, category: "http_4xx" };
  }
  return { ok: false, status, category: "http_5xx" };
}

async function readBoundedText(
  response: Response,
  maxBytes: number
): Promise<string | null> {
  const body = response.body as ReadableStream<Uint8Array> | null;
  const reader = body?.getReader();
  if (!reader) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(combined);
}

export interface SignedWebhookPost {
  url: string;
  origin: string;
  allowedHosts?: string;
  subscriptionId: string;
  webhookId: string;
  secrets: string[];
  body: string;
  now: number;
}

/** Sends one signed webhook POST with egress re-validation and manual redirects. */
export async function sendSignedWebhook(
  post: SignedWebhookPost
): Promise<DeliveryResult> {
  const checked = validateWebhookUrl(post.url, post.origin, post.allowedHosts);
  if (!checked) {
    return { ok: false, category: "egress_blocked" };
  }
  const timestampSec = Math.floor(post.now / 1000);
  const signature = await signWebhookPayload(
    post.webhookId,
    timestampSec,
    post.body,
    post.secrets
  );
  try {
    const response = await fetch(checked.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(fetchTimeoutMs),
      headers: {
        "Content-Type": "application/json",
        "webhook-id": post.webhookId,
        "webhook-timestamp": String(timestampSec),
        "webhook-signature": signature,
        "x-mcp-subscription-id": post.subscriptionId,
      },
      body: post.body,
    });
    await response.body?.cancel();
    return classifyStatus(response.status);
  } catch (error) {
    return {
      ok: false,
      category: isTimeoutError(error) ? "timeout" : "network_error",
    };
  }
}

const challengeResponse = z.object({ challenge: z.string().min(1).max(256) });

export interface VerifyEndpointInput {
  url: string;
  host: string;
  origin: string;
  allowedHosts?: string;
  subscriptionId: string;
  secret: string;
  rateLimit?: RateLimit;
  now: number;
}

export async function verifyWebhookEndpoint(
  input: VerifyEndpointInput
): Promise<{ ok: true } | { ok: false; category: FailureCategory }> {
  const checked = validateWebhookUrl(
    input.url,
    input.origin,
    input.allowedHosts
  );
  if (!checked) {
    return { ok: false, category: "egress_blocked" };
  }
  if (input.rateLimit) {
    const { success } = await input.rateLimit.limit({ key: checked.host });
    if (!success) {
      return { ok: false, category: "rate_limited" };
    }
  }
  const challenge = randomId("", 24);
  const webhookId = randomId("msg_verification_", 16);
  const body = JSON.stringify({ type: "verification", challenge });
  const timestampSec = Math.floor(input.now / 1000);
  const signature = await signWebhookPayload(webhookId, timestampSec, body, [
    input.secret,
  ]);
  try {
    const response = await fetch(checked.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(fetchTimeoutMs),
      headers: {
        "Content-Type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestampSec),
        "webhook-signature": signature,
        "x-mcp-subscription-id": input.subscriptionId,
      },
      body,
    });
    return await checkVerificationResponse(response, challenge);
  } catch (error) {
    return {
      ok: false,
      category: isTimeoutError(error) ? "timeout" : "network_error",
    };
  }
}

async function checkVerificationResponse(
  response: Response,
  expectedChallenge: string
): Promise<{ ok: true } | { ok: false; category: FailureCategory }> {
  const classified = classifyStatus(response.status);
  if (!classified.ok) {
    await response.body?.cancel();
    return {
      ok: false,
      category: classified.category ?? "verification_failed",
    };
  }
  try {
    const text = await readBoundedText(response, maxVerificationBytes);
    if (text === null) {
      return { ok: false, category: "verification_failed" };
    }
    const parsed = challengeResponse.safeParse(JSON.parse(text));
    if (
      !parsed.success ||
      !timingSafeEqualStrings(parsed.data.challenge, expectedChallenge)
    ) {
      return { ok: false, category: "verification_failed" };
    }
    return { ok: true };
  } catch {
    return { ok: false, category: "verification_failed" };
  }
}
