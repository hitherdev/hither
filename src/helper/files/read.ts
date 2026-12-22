import { constants } from "node:fs";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";

import { mediaType } from "../../shared/media";
import type { AccessPolicy } from "../../shared/protocol";
import { pathOf } from "../state";
import { open, observeFileAccess } from "./access";
import {
  isBinary,
  binaryMimeType,
  officeFormat,
  officeMimeTypes,
} from "./binary";
import type { OfficeFormat } from "./binary";
import { decodeCursor, encodeCursor } from "./completeness";
import type { Completeness } from "./completeness";
import { officeText } from "./office";
import { pdfText } from "./pdf-text";
import { listDirectory } from "./query";
import type { Entry } from "./walk";

const outputLimit = 1_000_000;
const scanLimit = 16_000_000;
interface ReadCursor {
  position: number;
  skip: number;
}
function readCursor(args: Record<string, unknown>, size: number): ReadCursor {
  if (!args.cursor) {
    return { position: 0, skip: Number(args.offset ?? 0) };
  }
  const value = decodeCursor(args.cursor);
  if (
    !Number.isSafeInteger(value.position) ||
    !Number.isSafeInteger(value.skip) ||
    Number(value.position) < 0 ||
    Number(value.position) > size ||
    Number(value.skip) < 0
  ) {
    throw new Error("invalid_cursor");
  }
  return { position: Number(value.position), skip: Number(value.skip) };
}
/** A folder reads as one page of its listing, with the same checks as `files.list`. */
async function readFolder(
  args: Record<string, unknown>,
  policy: AccessPolicy | undefined
) {
  return await listDirectory(
    { path: args.path, cursor: args.cursor, limit: args.limit },
    policy
  );
}
export async function readPage(
  args: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<
  Completeness & {
    entries?: Entry[];
    content?: string;
    binary?: boolean;
    format?: OfficeFormat;
    next?: string;
    base64?: string;
    mimeType?: string;
    name?: string;
    size?: number;
    text?: string;
    totalPages?: number;
  }
> {
  const opened = await openFile(pathOf(args.path));
  if (!opened) {
    return await readFolder(args, policy);
  }
  try {
    return await readContent(opened.handle, opened.info, args);
  } finally {
    await opened.handle.close();
  }
}
/** Opens `path` for reading, or returns null for a folder. */
async function openFile(
  path: string
): Promise<{ handle: FileHandle; info: Stats } | null> {
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    // Some platforms refuse to open a folder at all.
    if ((error as NodeJS.ErrnoException).code === "EISDIR") {
      return null;
    }
    throw error;
  }
  try {
    const info = await observeFileAccess(path, async () => await handle.stat());
    if (info.isDirectory()) {
      await handle.close();
      return null;
    }
    return { handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function readContent(
  handle: FileHandle,
  info: Stats,
  args: Record<string, unknown>
) {
  if (!info.isFile()) {
    throw new Error("regular_file_required");
  }
  const { size } = info;
  const sample = Buffer.alloc(Math.min(size, 4096));
  const { bytesRead } = await handle.read(sample, 0, sample.length, 0);
  const prefix = sample.subarray(0, bytesRead);
  if (args.encoding === "base64") {
    return await readBase64(
      handle,
      size,
      mediaType(prefix) ?? binaryMimeType(prefix, pathOf(args.path))
    );
  }
  const format = officeFormat(pathOf(args.path));
  if (format) {
    return await readOffice(handle, size, format, args);
  }
  const mimeType = mediaType(prefix);
  if (mimeType) {
    return await readMedia(handle, size, mimeType, basename(pathOf(args.path)));
  }
  if (isBinary(prefix)) {
    return {
      binary: true,
      mimeType: binaryMimeType(prefix, pathOf(args.path)),
      size,
      status: "partial" as const,
      skipped: [{ path: pathOf(args.path), reason: "binary" }],
      scannedBytes: bytesRead,
      next: 'Read again with encoding: "base64" for the exact bytes (up to 1 MB), or use transfer action download.',
    };
  }
  if (args.tail === true) {
    return await tailPage(handle, size, args);
  }
  return await forwardPage(handle, size, args);
}
function pageStatus(state: {
  expired: boolean;
  more: boolean;
  truncated: boolean;
}): Completeness["status"] {
  if (state.expired) {
    return "timed_out";
  }
  if (!state.more) {
    return "complete";
  }
  return state.truncated ? "truncated" : "partial";
}
async function forwardPage(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
  args: Record<string, unknown>
) {
  const state = readCursor(args, size);
  // Without a limit, read whole lines up to the byte limit, as files.read always
  // has. Callers that read, edit and write back a file depend on this.
  const limit =
    args.limit === undefined ? Number.MAX_SAFE_INTEGER : Number(args.limit);
  const deadline = Date.now() + 3000;
  const chunks: Buffer[] = [];
  let bytes = 0;
  let lines = 0;
  let scanned = 0;
  const buffer = Buffer.alloc(64_000);
  while (
    state.position < size &&
    scanned < scanLimit &&
    bytes < outputLimit &&
    lines < limit &&
    Date.now() < deadline
  ) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, scanLimit - scanned),
      state.position
    );
    if (!bytesRead) {
      break;
    }
    const consumed = consume(
      buffer.subarray(0, bytesRead),
      state,
      { limit, lines, bytes },
      chunks
    );
    state.position += consumed.count;
    scanned += consumed.count;
    ({ lines, bytes } = consumed);
  }
  const content = endOnCharacter(chunks, state, size);
  const more = state.position < size;
  const status = pageStatus({
    expired: Date.now() >= deadline,
    more,
    truncated: bytes >= outputLimit || scanned >= scanLimit,
  });
  return {
    content,
    status,
    scannedBytes: scanned,
    skipped: [],
    ...(more ? { cursor: encodeCursor(state) } : {}),
  } satisfies Completeness & { content: string };
}
/** Never end a page inside a UTF-8 character; the next page starts there. */
function endOnCharacter(
  chunks: Buffer[],
  state: ReadCursor,
  size: number
): string {
  const output = Buffer.concat(chunks);
  const kept = state.position < size ? utf8End(output) : output.length;
  state.position -= output.length - kept;
  return output.subarray(0, kept).toString("utf-8");
}
function consume(
  buffer: Buffer,
  state: ReadCursor,
  page: { limit: number; lines: number; bytes: number },
  chunks: Buffer[]
) {
  let count = 0;
  while (
    count < buffer.length &&
    page.lines < page.limit &&
    page.bytes < outputLimit
  ) {
    const newline = buffer.indexOf(10, count);
    let end = newline === -1 ? buffer.length : newline + 1;
    if (state.skip) {
      if (newline !== -1) {
        state.skip--;
      }
    } else {
      end = Math.min(end, count + outputLimit - page.bytes);
      chunks.push(Buffer.from(buffer.subarray(count, end)));
      page.bytes += end - count;
      if (newline !== -1 && end > newline) {
        page.lines++;
      }
    }
    count = end;
  }
  return { count, lines: page.lines, bytes: page.bytes };
}
async function tailPage(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
  args: Record<string, unknown>
) {
  const end = tailEnd(args.cursor, size);
  const start = Math.max(0, end - outputLimit);
  const buffer = Buffer.alloc(end - start);
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
  const data = buffer.subarray(0, bytesRead);
  const first = tailStart(data, start, Number(args.limit ?? 1000));
  const more = start + first.offset > 0;
  const text = data.subarray(first.offset).toString("utf-8");
  return {
    content: text.endsWith("\n") ? text.slice(0, -1) : text,
    status: tailStatus(more, first.lineStart),
    skipped: [],
    scannedBytes: bytesRead,
    ...(more ? { cursor: encodeCursor({ end: start + first.offset }) } : {}),
  } satisfies Completeness & { content: string };
}
function tailStatus(more: boolean, lineStart: boolean): Completeness["status"] {
  if (!more) {
    return "complete";
  }
  return lineStart ? "partial" : "truncated";
}

function tailEnd(cursor: unknown, size: number): number {
  const value = cursor ? decodeCursor(cursor) : {};
  const end = value.end === undefined ? size : Number(value.end);
  if (!Number.isSafeInteger(end) || end < 0 || end > size) {
    throw new Error("invalid_cursor");
  }
  return end;
}
interface TailStart {
  offset: number;
  lineStart: boolean;
}
/** Where the last `limit` lines of the window begin. */
function tailStart(data: Buffer, start: number, limit: number): TailStart {
  let at = data.length - (data.at(-1) === 10 ? 1 : 0);
  for (let found = 0; found < limit; found++) {
    const newline = data.lastIndexOf(10, at - 1);
    if (newline === -1) {
      return windowStart(data, start);
    }
    at = newline;
  }
  return { offset: at + 1, lineStart: true };
}
/**
 * A window that begins mid-file leaves its first, possibly partial, line for
 * the next page, which ends there. A window without any line break returns
 * from its first whole character so a very long line is never skipped.
 */
function windowStart(data: Buffer, start: number): TailStart {
  if (!start) {
    return { offset: 0, lineStart: true };
  }
  const newline = data.indexOf(10);
  if (newline !== -1 && newline + 1 < data.length) {
    return { offset: newline + 1, lineStart: true };
  }
  return { offset: utf8Start(data), lineStart: false };
}
function utf8Start(data: Buffer): number {
  let at = 0;
  while (at < data.length && ((data[at] ?? 0) & 0xc0) === 0x80) {
    at++;
  }
  return at;
}
function utf8CharWidth(byte: number): number {
  if (byte >= 0xf0) {
    return 4;
  }
  if (byte >= 0xe0) {
    return 3;
  }
  return byte >= 0xc0 ? 2 : 1;
}
/** Length of `data` without a trailing incomplete UTF-8 sequence. */
function utf8End(data: Buffer): number {
  let lead = data.length - 1;
  while (
    lead >= 0 &&
    data.length - lead < 4 &&
    ((data[lead] ?? 0) & 0xc0) === 0x80
  ) {
    lead--;
  }
  if (lead < 0) {
    return data.length;
  }
  const width = utf8CharWidth(data[lead] ?? 0);
  return lead + width > data.length ? lead : data.length;
}

async function readMedia(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
  mimeType: string,
  name: string
) {
  const cap = mimeType === "application/pdf" ? 4_000_000 : 1_000_000;
  if (size > cap) {
    throw new Error("media_too_large: use transfer action download");
  }
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(
      bytes,
      offset,
      size - offset,
      offset
    );
    if (!bytesRead) {
      throw new Error("file_changed_during_read");
    }
    offset += bytesRead;
  }
  const extracted =
    mimeType === "application/pdf" ? await pdfText(bytes) : undefined;
  return {
    ...extracted,
    content: `${name}: ${mimeType}, ${size} bytes${extracted ? `. ${extracted.summary}` : ""}`,
    name,
    size,
    mimeType,
    base64: bytes.toString("base64"),
    status: "complete" as const,
    scannedBytes: size,
    skipped: [],
  };
}

async function readBase64(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
  mimeType: string
) {
  if (size > outputLimit) {
    throw new Error("file_too_large: use transfer action download");
  }
  const bytes = Buffer.alloc(size);
  let position = 0;
  while (position < size) {
    const { bytesRead } = await handle.read(
      bytes,
      position,
      size - position,
      position
    );
    if (!bytesRead) {
      throw new Error("file_changed_during_read");
    }
    position += bytesRead;
  }
  return {
    base64: bytes.toString("base64"),
    mimeType,
    size,
    status: "complete" as const,
    skipped: [],
    scannedBytes: size,
  };
}

async function readOffice(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
  format: OfficeFormat,
  args: Record<string, unknown>
) {
  if (size > 20_000_000) {
    throw new Error("office_archive_limit");
  }
  const bytes = Buffer.alloc(size);
  let position = 0;
  while (position < size) {
    const { bytesRead } = await handle.read(
      bytes,
      position,
      size - position,
      position
    );
    if (!bytesRead) {
      throw new Error("file_changed_during_read");
    }
    position += bytesRead;
  }
  return {
    ...officeText(bytes, format, args),
    mimeType: officeMimeTypes[format],
    size,
  };
}
