import { timingSafeEqual } from "node:crypto";

import { ApiError } from "../shared/api-error";

export const randomToken = (bytes = 32) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
export const hash = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
    ),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");

const encode = (value: string) => new TextEncoder().encode(value);

export async function secretMatches(
  provided: string,
  expected: string
): Promise<boolean> {
  return timingSafeEqual(
    encode(await hash(provided)),
    encode(await hash(expected))
  );
}
export const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
export function failure(message: string, status: number): Response {
  const response = json({ error: message }, status);
  if (status === 401) {
    response.headers.set("WWW-Authenticate", "Bearer");
  }
  return response;
}
export const bearer = (request: Request) =>
  request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";

export const maxRequestBytes = 1_500_000;

function parseObject(bytes: Uint8Array): object {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError("invalid_json", 400);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("json_object_required", 400);
  }
  return value;
}

export async function readRequestBytes(request: Request) {
  if (Number(request.headers.get("Content-Length")) > maxRequestBytes) {
    throw new ApiError("request_too_large", 413);
  }
  if (!request.body) {
    return new Uint8Array(0);
  }
  const reader =
    request.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maxRequestBytes) {
        await reader.cancel();
        throw new ApiError("request_too_large", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function body<T>(request: Request): Promise<T> {
  const bytes = await readRequestBytes(request);
  // Callers validate the fields they read; this only proves it is an object.
  return parseObject(bytes) as T;
}

export function rejectCredentialQuery(request: Request): void {
  const keys = new URL(request.url).searchParams;
  for (const key of keys.keys()) {
    if (
      /^(?:access_token|refresh_token|agent_token|token|pollToken|deviceToken)$/i.test(
        key
      )
    ) {
      throw new ApiError("credential_in_url", 400);
    }
  }
}
