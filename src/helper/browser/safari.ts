// Adapted from T3 Code BrowserImport/SafariCookies.ts. See THIRD_PARTY_NOTICES.md.
import { cookieScope } from "./cookie";
import type { BrowserCookie } from "./cookie";

function invalid(): never {
  throw new Error("browser_cookie_file_invalid");
}

function stringAt(record: Buffer, offset: number): string {
  if (offset < 56 || offset >= record.length) {
    return invalid();
  }
  const end = record.indexOf(0, offset);
  if (end === -1) {
    return invalid();
  }
  return record.toString("utf-8", offset, end);
}

function parseRecord(record: Buffer): BrowserCookie {
  const flags = record.readUInt32LE(8);
  const host = stringAt(record, record.readUInt32LE(16));
  const name = stringAt(record, record.readUInt32LE(20));
  const path = stringAt(record, record.readUInt32LE(24)) || "/";
  const value = stringAt(record, record.readUInt32LE(28));
  const expiry = record.readDoubleLE(40);
  if (!host || !name || !Number.isFinite(expiry)) {
    return invalid();
  }
  const secure = (flags & 1) !== 0;
  return {
    ...cookieScope(host, path, secure),
    name,
    value,
    path,
    secure,
    httpOnly: (flags & 4) !== 0,
    ...(expiry > 0 ? { expires: Math.floor(expiry) + 978_307_200 } : {}),
    sameSite: "Lax",
  };
}

function parsePage(page: Buffer): BrowserCookie[] {
  if (page.length < 12 || page.readUInt32BE(0) !== 256) {
    return invalid();
  }
  const count = page.readUInt32LE(4);
  const tableEnd = 12 + count * 4;
  if (tableEnd > page.length) {
    return invalid();
  }
  const accepted: { start: number; end: number }[] = [];
  const cookies: BrowserCookie[] = [];
  for (let i = 0; i < count; i++) {
    const start = page.readUInt32LE(8 + i * 4);
    if (start < tableEnd || start + 56 > page.length) {
      return invalid();
    }
    const size = page.readUInt32LE(start);
    const end = start + size;
    if (size < 56 || end > page.length) {
      return invalid();
    }
    if (accepted.some((range) => start < range.end && end > range.start)) {
      return invalid();
    }
    accepted.push({ start, end });
    cookies.push(parseRecord(page.subarray(start, end)));
  }
  return cookies;
}

export function parseSafariCookies(buffer: Buffer): BrowserCookie[] {
  if (buffer.length < 8 || buffer.toString("latin1", 0, 4) !== "cook") {
    return invalid();
  }
  const count = buffer.readUInt32BE(4);
  let offset = 8 + count * 4;
  if (offset > buffer.length) {
    return invalid();
  }
  const cookies: BrowserCookie[] = [];
  for (let i = 0; i < count; i++) {
    const size = buffer.readUInt32BE(8 + i * 4);
    if (size < 12 || offset + size > buffer.length) {
      return invalid();
    }
    cookies.push(...parsePage(buffer.subarray(offset, offset + size)));
    offset += size;
  }
  validateTrailer(buffer, offset);
  return cookies;
}

function validateTrailer(buffer: Buffer, offset: number): void {
  const trailer = buffer.length - offset;
  if (trailer === 0 || trailer === 8) {
    return;
  }
  if (trailer >= 12 && trailer === 12 + buffer.readUInt32BE(offset + 8)) {
    return;
  }
  invalid();
}
