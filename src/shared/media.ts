/** Recognize supported media from file signatures, independent of its name. */
export function mediaType(bytes: Uint8Array): string | undefined {
  const starts = (signature: number[]) =>
    signature.every((byte, index) => bytes[index] === byte);
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) {
    return "image/png";
  }
  if (starts([255, 216, 255])) {
    return "image/jpeg";
  }
  const text = new TextDecoder().decode(bytes.subarray(0, 12));
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) {
    return "image/gif";
  }
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") {
    return "image/webp";
  }
  if (text.startsWith("%PDF-")) {
    return "application/pdf";
  }
  return undefined;
}

const typesByExtension = new Map([
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["txt", "text/plain"],
  ["csv", "text/csv"],
  ["json", "application/json"],
]);

/** The MIME type a file's extension names, when Hither knows it. */
export function mimeTypeForPath(path: string): string | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1];
  return extension ? typesByExtension.get(extension.toLowerCase()) : undefined;
}
