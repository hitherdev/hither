import { inflateRawSync, crc32 } from "node:zlib";

const inflatedLimit = 20_000_000;
const entryLimit = 2000;

/** Read bounded central-directory entries without extracting paths to disk. */
export function unzipOffice(bytes: Buffer): Map<string, Buffer> {
  try {
    return readArchive(bytes);
  } catch (error) {
    if (error instanceof Error && error.message === "office_archive_limit") {
      throw error;
    }
    throw new Error("office_archive_invalid", { cause: error });
  }
}
function archiveEnd(bytes: Buffer): number {
  let end = bytes.length - 22;
  const floor = Math.max(0, end - 65_535);
  while (end >= floor && bytes.readUInt32LE(end) !== 0x06_05_4b_50) {
    end--;
  }
  if (
    end < floor ||
    bytes.readUInt16LE(end + 4) !== 0 ||
    bytes.readUInt16LE(end + 6) !== 0
  ) {
    throw new Error("invalid");
  }
  return end;
}
function readArchive(bytes: Buffer): Map<string, Buffer> {
  const end = archiveEnd(bytes);
  const count = bytes.readUInt16LE(end + 10);
  if (count > entryLimit) {
    throw new Error("office_archive_limit");
  }
  let position = bytes.readUInt32LE(end + 16);
  let total = 0;
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(position) !== 0x02_01_4b_50) {
      throw new Error("invalid");
    }
    const size = bytes.readUInt32LE(position + 24);
    total += size;
    if (total > inflatedLimit) {
      throw new Error("office_archive_limit");
    }
    const nameLength = bytes.readUInt16LE(position + 28);
    const name = bytes
      .subarray(position + 46, position + 46 + nameLength)
      .toString("utf-8");
    if (entries.has(name)) {
      throw new Error("invalid");
    }
    entries.set(name, inflateEntry(bytes, position, size));
    position +=
      46 +
      nameLength +
      bytes.readUInt16LE(position + 30) +
      bytes.readUInt16LE(position + 32);
  }
  if (position > end) {
    throw new Error("invalid");
  }
  return entries;
}
function inflateEntry(bytes: Buffer, position: number, size: number): Buffer {
  const flags = bytes.readUInt16LE(position + 8);
  const method = bytes.readUInt16LE(position + 10);
  const compressed = bytes.readUInt32LE(position + 20);
  const local = bytes.readUInt32LE(position + 42);
  if (flags & 1 || bytes.readUInt32LE(local) !== 0x04_03_4b_50) {
    throw new Error("invalid");
  }
  const start =
    local +
    30 +
    bytes.readUInt16LE(local + 26) +
    bytes.readUInt16LE(local + 28);
  if (start + compressed > bytes.length) {
    throw new Error("invalid");
  }
  const data = bytes.subarray(start, start + compressed);
  let output: Buffer;
  if (method === 0) {
    output = data;
  } else if (method === 8) {
    output = inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
  } else {
    throw new Error("invalid");
  }
  if (
    output.length !== size ||
    crc32(output) !== bytes.readUInt32LE(position + 16)
  ) {
    throw new Error("invalid");
  }
  return output;
}
