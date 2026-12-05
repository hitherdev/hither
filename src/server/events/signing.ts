import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

const secretPrefix = "whsec_";
const strictBase64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function parseWebhookSecret(
  secret: string
): Uint8Array<ArrayBuffer> | null {
  if (!secret.startsWith(secretPrefix)) {
    return null;
  }
  const encoded = secret.slice(secretPrefix.length);
  if (!encoded || !strictBase64.test(encoded)) {
    return null;
  }
  const raw = Buffer.from(encoded, "base64");
  if (raw.byteLength < 24 || raw.byteLength > 64) {
    return null;
  }
  const bytes = new Uint8Array(raw.byteLength);
  bytes.set(raw);
  return bytes;
}

async function signOne(
  secret: string,
  payload: Uint8Array<ArrayBuffer>
): Promise<string> {
  const keyBytes = parseWebhookSecret(secret);
  if (!keyBytes) {
    throw new Error("invalid_webhook_secret");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, payload);
  return `v1,${Buffer.from(digest).toString("base64")}`;
}

/** Signs Standard Webhooks payloads over `${webhookId}.${timestamp}.${body}`. */
export async function signWebhookPayload(
  webhookId: string,
  timestampSec: number,
  body: string,
  secrets: string[]
): Promise<string> {
  const payload = new TextEncoder().encode(
    `${webhookId}.${timestampSec}.${body}`
  );
  const signatures = await Promise.all(
    secrets.map(async (secret) => await signOne(secret, payload))
  );
  return signatures.join(" ");
}

export function randomId(prefix: string, bytes = 16): string {
  const random = crypto.getRandomValues(new Uint8Array(bytes));
  return `${prefix}${Buffer.from(random).toString("base64url")}`;
}

export function randomHex(bytes = 8): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString(
    "hex"
  );
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Buffer.from(digest).toString("hex");
}

export async function subscriptionId(
  agentId: string,
  normalizedUrl: string,
  name: string,
  canonicalArgsJson: string
): Promise<string> {
  const digest = await sha256Hex(
    JSON.stringify([agentId, normalizedUrl, name, canonicalArgsJson])
  );
  return `sub_${digest.slice(0, 32)}`;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf-8");
  const right = Buffer.from(b, "utf-8");
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  return timingSafeEqual(left, right);
}
