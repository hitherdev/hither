export type { Completeness } from "../../shared/operation-types";
export function encodeCursor(value: object): string {
  const encoded = Buffer.from(JSON.stringify(value)).toString("base64url");
  if (encoded.length > 32_000) {
    throw new Error("cursor_too_large; reduce depth");
  }
  return encoded;
}
export function decodeCursor(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length > 32_000) {
    throw new Error("invalid_cursor");
  }
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf-8")
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_cursor");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error("invalid_cursor");
  }
}
