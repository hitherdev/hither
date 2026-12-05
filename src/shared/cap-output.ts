import type { OperationReply } from "./protocol";

/** Keep result metadata and output tails within the serialized reply budget. */
export function capOutput(
  reply: OperationReply,
  limit: number
): OperationReply {
  const { result } = reply;
  if (!result || typeof result !== "object" || size(reply) <= limit) {
    return reply;
  }
  if (!("stdout" in result) || typeof result.stdout !== "string") {
    return reply;
  }
  const { stdout } = result;
  const stderr =
    "stderr" in result && typeof result.stderr === "string"
      ? result.stderr
      : "";
  const outputBytes = bytes(stdout) + bytes(stderr);
  const bytesDropped = previousBytesDropped(result);
  const candidate = (length: number): OperationReply => {
    const keptStdout = tail(stdout, length);
    const keptStderr = tail(stderr, length);
    return {
      ...reply,
      result: {
        ...result,
        stdout: keptStdout,
        stderr: keptStderr,
        truncated: true,
        bytesDropped:
          bytesDropped + outputBytes - bytes(keptStdout) - bytes(keptStderr),
      },
    };
  };
  let low = 0;
  let high = Math.max(stdout.length, stderr.length);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size(candidate(middle)) <= limit) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return candidate(low);
}

function size(value: OperationReply): number {
  return bytes(JSON.stringify(value));
}

function tail(value: string, length: number): string {
  let start = Math.max(0, value.length - length);
  const first = value.codePointAt(start) ?? 0;
  if (first >= 0xdc_00 && first <= 0xdf_ff) {
    start++;
  }
  return value.slice(start);
}

function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function previousBytesDropped(result: object): number {
  if ("bytesDropped" in result && typeof result.bytesDropped === "number") {
    return result.bytesDropped;
  }
  return 0;
}
