import { createHash } from "node:crypto";

export const turnstileSiteKey = "1x00000000000000000000AA";
export const turnstileSecretKey = "1x0000000000000000000000000000000AA";

export function turnstileProof(id, hostname = "localhost", overrides = {}) {
  return Buffer.from(
    JSON.stringify({
      success: true,
      hostname,
      action: "oauth_anonymous",
      cdata: createHash("sha256").update(id).digest("hex"),
      ...overrides,
    })
  ).toString("base64url");
}

export async function siteverifyResponse(input, init) {
  const request = new Request(input, init);
  const fields = new URLSearchParams(await request.text());
  if (fields.get("secret") !== turnstileSecretKey) {
    return Response.json({ success: false });
  }
  try {
    return Response.json(
      JSON.parse(Buffer.from(fields.get("response"), "base64url").toString())
    );
  } catch {
    return Response.json({ success: false });
  }
}
