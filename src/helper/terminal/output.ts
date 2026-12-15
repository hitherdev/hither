/** Largest page one read returns. */
export const maxPageBytes = 524_288;
const initialSize = 65_536;

export interface OutputPage {
  stdout: string;
  stderr: string;
  /** Absolute cursor after this page; pass it to the next read. */
  cursor: number;
  /** Bytes between the requested cursor and this page that were discarded. */
  bytesDropped: number;
  /** More output is already buffered after `cursor`. */
  more: boolean;
}

/**
 * The newest `capacity` bytes of a session's output, tagged by stream.
 * Absolute byte cursors remain meaningful after old output is discarded.
 * Storage starts small and grows only as a session writes more.
 */
export class OutputBuffer {
  private bytes: Buffer;
  private streams: Uint8Array;
  private end = 0;
  private length = 0;
  private ended = false;
  private readonly capacity: number;

  /** No later chunk can complete a trailing partial character. */
  finish(): void {
    this.ended = true;
  }
  constructor(capacity = 1_000_000) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error("invalid_capacity");
    }
    this.capacity = capacity;
    this.bytes = Buffer.alloc(Math.min(capacity, initialSize));
    this.streams = new Uint8Array(this.bytes.length);
  }
  get cursor(): number {
    return this.end;
  }
  append(chunk: Buffer, stream: "stdout" | "stderr" = "stdout"): void {
    this.reserve(this.length + chunk.length);
    const size = this.bytes.length;
    const kept = chunk.subarray(Math.max(0, chunk.length - size));
    const next = this.end + chunk.length;
    const head = (next - kept.length) % size;
    const first = Math.min(kept.length, size - head);
    kept.copy(this.bytes, head, 0, first);
    kept.copy(this.bytes, 0, first);
    const tag = stream === "stderr" ? 1 : 0;
    this.streams.fill(tag, head, head + first);
    this.streams.fill(tag, 0, kept.length - first);
    this.end = next;
    this.length = Math.min(size, this.length + chunk.length);
  }
  /** Grows storage toward `needed` bytes, keeping each byte at `cursor % size`. */
  private reserve(needed: number): void {
    const size = this.bytes.length;
    if (needed <= size || size === this.capacity) {
      return;
    }
    const grown = Math.min(this.capacity, Math.max(size * 2, needed));
    const bytes = Buffer.alloc(grown);
    const streams = new Uint8Array(grown);
    for (let at = this.end - this.length; at < this.end; at++) {
      bytes[at % grown] = this.bytes[at % size] ?? 0;
      streams[at % grown] = this.streams[at % size] ?? 0;
    }
    this.bytes = bytes;
    this.streams = streams;
  }
  private byte(at: number): number {
    return this.bytes[at % this.bytes.length] ?? 0;
  }
  private stream(at: number): number {
    return this.streams[at % this.streams.length] ?? 0;
  }
  /** Refuses a cursor past the output written so far. */
  checkCursor(cursor: number): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.end) {
      throw new Error("invalid_cursor");
    }
  }
  /** Moves `stop` back until no stream's last character is cut short. */
  private characterBoundary(start: number, stop: number): number {
    if (this.ended && stop === this.end) {
      return stop;
    }
    // Step back over split characters. If interleaved or malformed bytes
    // would pin the cursor forever, decode the page with replacements.
    let boundary = stop;
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = this.streamBoundary(start, boundary);
      if (next === boundary) {
        return next === start && stop < this.end ? stop : next;
      }
      boundary = next;
    }
    return stop;
  }
  private streamBoundary(start: number, stop: number): number {
    return Math.min(
      stop,
      this.incompleteLead(start, stop, 0) ?? stop,
      this.incompleteLead(start, stop, 1) ?? stop
    );
  }
  /** Where one stream's last character starts, if it ends after `stop`. */
  private incompleteLead(
    start: number,
    stop: number,
    tag: number
  ): number | null {
    let lead = stop - 1;
    let continuation = 0;
    for (; lead >= start; lead--) {
      if (this.stream(lead) !== tag) {
        continue;
      }
      if ((this.byte(lead) & 0xc0) !== 0x80) {
        break;
      }
      continuation++;
    }
    if (lead < start || continuation > 3) {
      return null;
    }
    const b = this.byte(lead);
    const width = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return continuation + 1 < width ? lead : null;
  }
  read(cursor = 0, maxBytes = 65_536): OutputPage {
    this.checkCursor(cursor);
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 4 ||
      maxBytes > maxPageBytes
    ) {
      throw new Error("invalid_max_bytes");
    }
    return this.page(cursor, maxBytes);
  }
  /** A queued command returns all retained output once, after exit. */
  readAll(): OutputPage {
    return this.page(0, this.capacity);
  }
  private page(cursor: number, maxBytes: number): OutputPage {
    const start = this.firstRetained(cursor);
    const stop = this.characterBoundary(
      start,
      Math.min(this.end, start + maxBytes)
    );
    const [stdout, stderr] = this.streamsBetween(start, stop);
    return {
      stdout,
      stderr,
      cursor: stop,
      bytesDropped: start - cursor,
      // An unfinished character on a live stream needs more input, not another page.
      more: start + maxBytes < this.end,
    };
  }
  /** The first whole character at or after `cursor` still held. */
  private firstRetained(cursor: number): number {
    let start = Math.max(cursor, this.end - this.length);
    // Discarded output can leave the oldest retained byte mid-character.
    if (start > cursor) {
      while (start < this.end && (this.byte(start) & 0xc0) === 0x80) {
        start++;
      }
    }
    return start;
  }
  private streamsBetween(start: number, stop: number): [string, string] {
    const parts: [Buffer[], Buffer[]] = [[], []];
    let run = start;
    while (run < stop) {
      const tag = this.stream(run);
      let after = run + 1;
      while (after < stop && this.stream(after) === tag) {
        after++;
      }
      parts[tag === 1 ? 1 : 0].push(this.slice(run, after));
      run = after;
    }
    return [
      Buffer.concat(parts[0]).toString("utf-8"),
      Buffer.concat(parts[1]).toString("utf-8"),
    ];
  }
  /** The newest output of both streams together, as last shown. */
  recent(maxBytes: number): string {
    return this.slice(
      Math.max(this.end - this.length, this.end - maxBytes),
      this.end
    ).toString("utf-8");
  }
  private slice(start: number, stop: number): Buffer {
    const size = this.bytes.length;
    const head = start % size;
    const count = stop - start;
    const first = Math.min(count, size - head);
    if (first === count) {
      return Buffer.from(this.bytes.subarray(head, head + count));
    }
    return Buffer.concat([
      this.bytes.subarray(head, size),
      this.bytes.subarray(0, count - first),
    ]);
  }
}
