import { z } from "zod";

export function mediaContent(reply: unknown) {
  const parsed = z
    .looseObject({
      ok: z.literal(true),
      result: z.looseObject({
        base64: z.string(),
        mimeType: z.enum([
          "image/png",
          "image/jpeg",
          "image/gif",
          "image/webp",
          "application/pdf",
        ]),
        name: z.string(),
        content: z.string(),
        text: z.string().optional(),
      }),
    })
    .safeParse(reply);
  if (!parsed.success) {
    return;
  }
  const value = parsed.data.result;
  // The PDF's extracted text gets its own block, so it isn't sent twice.
  const { base64: _base64, text: _text, ...metadata } = value;
  const text = {
    type: "text" as const,
    text: JSON.stringify({ ...parsed.data, result: metadata }),
  };
  if (value.mimeType === "application/pdf") {
    return [
      text,
      {
        type: "text" as const,
        text:
          value.text ?? "PDF text unavailable; the PDF resource is attached.",
      },
      {
        type: "resource" as const,
        resource: {
          uri: `hither-file:///${encodeURIComponent(value.name)}`,
          mimeType: value.mimeType,
          blob: value.base64,
        },
      },
    ];
  }
  return [
    text,
    { type: "image" as const, data: value.base64, mimeType: value.mimeType },
  ];
}
