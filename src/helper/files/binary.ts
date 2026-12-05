import { extname } from "node:path";

import { mimeTypeForPath } from "../../shared/media";

/** Sample bytes, preserving valid UTF-8 sequences and ignoring a cut final character. */
export function isBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 4096);
  if (sample.includes(0)) {
    return true;
  }
  const text = new TextDecoder("utf-8").decode(sample, {
    stream: bytes.length >= 4096,
  });
  let suspicious = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (
      code === 0xff_fd ||
      code < 8 ||
      (code > 13 && code < 32) ||
      code === 127
    ) {
      suspicious++;
    }
  }
  return suspicious > 0 && suspicious / text.length > 0.1;
}

export const officeMimeTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export type OfficeFormat = keyof typeof officeMimeTypes;

export function officeFormat(path: string): OfficeFormat | undefined {
  const extension = extname(path).slice(1).toLowerCase();
  return Object.keys(officeMimeTypes).find(
    (format): format is OfficeFormat => format === extension
  );
}

export function binaryMimeType(bytes: Uint8Array, path: string): string {
  if (bytes[0] === 31 && bytes[1] === 139) {
    return "application/gzip";
  }
  const format = officeFormat(path);
  if (format) {
    return officeMimeTypes[format];
  }
  if (bytes[0] === 80 && bytes[1] === 75) {
    return "application/zip";
  }
  return mimeTypeForPath(path) ?? "application/octet-stream";
}
