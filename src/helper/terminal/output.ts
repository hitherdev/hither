/** Absolute byte cursors remain meaningful after old output is discarded. */
export class OutputBuffer {
  private readonly bytes: Buffer;
  private readonly streams: Uint8Array;
  private end = 0;
  private length = 0;
  private readonly capacity: number;
  constructor(capacity = 1_000_000) {
    this.capacity = capacity;
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error("invalid_capacity");
    }
    this.bytes = Buffer.alloc(capacity);
    this.streams = new Uint8Array(capacity);
  }
  get cursor(): number {
    return this.end;
  }
  append(chunk: Buffer, stream: "stdout" | "stderr" = "stdout"): void {
    const next = this.end + chunk.length;
    const kept = chunk.subarray(Math.max(0, chunk.length - this.capacity));
    const head = (next - kept.length) % this.capacity;
    const first = Math.min(kept.length, this.capacity - head);
    kept.copy(this.bytes, head, 0, first);
    kept.copy(this.bytes, 0, first);
    this.streams.fill(stream === "stderr" ? 1 : 0, head, head + first);
    this.streams.fill(stream === "stderr" ? 1 : 0, 0, kept.length - first);
    this.end = next;
    this.length = Math.min(this.capacity, this.length + chunk.length);
  }
  private byte(at: number): number {
    return this.bytes[at % this.capacity] ?? 0;
  }
  private characterBoundary(start: number, stop: number): number {
    // Keep a trailing incomplete character for the next read, including split data events.
    let lead = stop - 1;
    while (lead >= start && (this.byte(lead) & 0xc0) === 0x80) {
      lead--;
    }
    if (lead >= start) {
      const b = this.byte(lead);
      const width = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
      if (lead + width > stop) {
        return lead;
      }
    }
    return stop;
  }
  private validateRead(cursor: number, maxBytes: number): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.end) {
      throw new Error("invalid_cursor");
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 4 || maxBytes > 524_288) {
      throw new Error("invalid_max_bytes");
    }
  }
  read(cursor = 0, maxBytes = 65_536) {
    this.validateRead(cursor, maxBytes);
    let start = Math.max(cursor, this.end - this.length);
    while (start < this.end && (this.byte(start) & 0xc0) === 0x80) {
      start++;
    }
    let stop = Math.min(this.end, start + maxBytes);
    stop = this.characterBoundary(start, stop);
    const data = Buffer.alloc(stop - start);
    const head = start % this.capacity;
    const first = Math.min(data.length, this.capacity - head);
    this.bytes.copy(data, 0, head, head + first);
    this.bytes.copy(data, first, 0, data.length - first);
    const stdout: number[] = [];
    const stderr: number[] = [];
    for (let index = start; index < stop; index++) {
      const target = this.streams[index % this.capacity] ? stderr : stdout;
      target.push(this.byte(index));
    }
    return {
      stdout: Buffer.from(stdout).toString("utf-8"),
      stderr: Buffer.from(stderr).toString("utf-8"),
      data: data.toString("utf-8"),
      cursor: stop,
      bytesDropped: start - cursor,
      more: stop < this.end,
    };
  }
}
