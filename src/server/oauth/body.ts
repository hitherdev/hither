import { ApiError } from "../../shared/api-error";

export async function oauthBody(request: Request | Response, maximum = 16_384) {
  if (Number(request.headers.get("Content-Length")) > maximum) {
    throw new ApiError("invalid_request", 400);
  }
  const reader = request.body?.getReader() as
    | ReadableStreamDefaultReader<Uint8Array>
    | undefined;
  if (!reader) {
    throw new ApiError("invalid_request", 400);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      length += value.byteLength;
      if (length > maximum) {
        throw new ApiError("invalid_request", 400);
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function oauthForm(request: Request) {
  const input = new URLSearchParams(await oauthBody(request));
  for (const key of input.keys()) {
    if (input.getAll(key).length !== 1) {
      throw new ApiError("invalid_request", 400);
    }
  }
  return input;
}
