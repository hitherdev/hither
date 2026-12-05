export type SnapshotKind = "browser" | "desktop";

const DEFAULT_SNAPSHOT_MAX_BYTES = 48_000;

export interface SnapshotTruncationStats {
  originalBytes: number;
  finalBytes: number;
  droppedSections: string[];
  droppedNoisyLines: number;
  droppedRepetitiveLines: number;
  shortenedStaticLines: number;
  droppedStaticLines: number;
  totalInteractiveRefs: number;
  keptInteractiveRefs: number;
  droppedInteractiveRefs: number;
}

export interface SnapshotTruncationResult {
  text: string;
  truncated: boolean;
  stats: SnapshotTruncationStats;
}

type LineKind = "header" | "interactive" | "static";

interface ClassifiedLine {
  id: number;
  text: string;
  bytes: number;
  kind: LineKind;
  keep: boolean;
}

interface ParsedSection {
  title: string | null;
  noisy: boolean;
  lines: string[];
}

const NOISY_SECTION_PATTERN =
  /^(?:latest\s+)?(?:console|network|diagnostics?|warnings?|debug|logs?|traces?|perf|performance|metrics?|timings?|raw|stack)\b/i;
const SECTION_HEADING_PATTERN = /^(?:#{1,4}\s+(.+?)|===\s*(.+?)\s*===)\s*$/;
const HEADER_LINE_PATTERN =
  /^(?:#{1,4}\s|===\s|(?:App|Window|Title|Page|URL|url|window_id|app)\s*:|\[window\b|\s*(?:RootWebArea|WebArea)\b)/;
const REF_PATTERN =
  /\buid=[A-Za-z0-9_-]+\b|\[ref=[^\]]+\]|\bref(?:_id)?=["']?[A-Za-z0-9_@.-]+|@[a-zA-Z]\d+\b|\[e\d+\]/;
const REF_TOKENS = new RegExp(REF_PATTERN.source, "g");
const INTERACTIVE_ROLE_PATTERN =
  /(?:^|[\s[("',:])(?:button|link|textbox|textfield|text_field|input|checkbox|radio|combobox|select|menuitem|tab|switch|slider|searchbox|spinbutton|option|treeitem|listbox|textarea|toggle|dropdown|menu|submit)(?:$|[\s\])"',:])/i;
const STATIC_ROLE_PATTERN =
  /(?:^|[\s[("',:])(?:StaticText|InlineTextBox|generic|none|presentation|paragraph|LineBreak|text|label|heading|img|image|separator)(?:$|[\s\])"',:])/i;

const encoder = new TextEncoder();

export function isSnapshotToolName(name: string): boolean {
  return (
    name === "take_snapshot" ||
    name === "desktop_snapshot" ||
    name.endsWith("_snapshot")
  );
}

export function utf8Bytes(value: string): number {
  return encoder.encode(value).byteLength;
}

export function truncateSnapshotResult(
  result: unknown,
  options?: { maxBytes?: number; kind?: SnapshotKind }
): unknown {
  const maxBytes = options?.maxBytes ?? DEFAULT_SNAPSHOT_MAX_BYTES;
  if (!isContentResult(result)) {
    return result;
  }
  const textIndexes = result.content.flatMap((block, index) =>
    isTextBlock(block) ? [index] : []
  );
  if (textIndexes.length === 0) {
    return result;
  }
  const totalTextBytes = textIndexes.reduce(
    (sum, index) => sum + utf8Bytes((result.content[index] as TextBlock).text),
    0
  );
  if (totalTextBytes <= maxBytes) {
    return result;
  }
  let remainingBudget = maxBytes;
  let changed = false;
  const nextContent = result.content.map((block, index) => {
    if (!isTextBlock(block)) {
      return block;
    }
    const position = textIndexes.indexOf(index);
    const remainingBlocks = textIndexes.length - position;
    const blockBytes = utf8Bytes(block.text);
    const share = Math.max(
      128,
      Math.floor(remainingBudget / Math.max(1, remainingBlocks))
    );
    const target = Math.min(blockBytes, share);
    const truncated = truncateSnapshotText(block.text, target, options?.kind);
    remainingBudget = Math.max(0, remainingBudget - truncated.stats.finalBytes);
    if (truncated.truncated) {
      changed = true;
      return { ...block, text: truncated.text };
    }
    return block;
  });
  return changed ? { ...result, content: nextContent } : result;
}

export function truncateSnapshotText(
  text: string,
  maxBytes: number,
  kind?: SnapshotKind
): SnapshotTruncationResult {
  const originalBytes = utf8Bytes(text);
  const stats: SnapshotTruncationStats = {
    originalBytes,
    finalBytes: originalBytes,
    droppedSections: [],
    droppedNoisyLines: 0,
    droppedRepetitiveLines: 0,
    shortenedStaticLines: 0,
    droppedStaticLines: 0,
    totalInteractiveRefs: 0,
    keptInteractiveRefs: 0,
    droppedInteractiveRefs: 0,
  };
  if (originalBytes <= maxBytes) {
    return { text, truncated: false, stats };
  }
  const body = new KeptBody(applyTier1(text, stats), stats, maxBytes, kind);
  if (body.fits() || applyTier2(body) || applyTier3(body)) {
    return body.assemble();
  }
  return body.hardCap();
}

interface TextBlock {
  type: "text";
  text: string;
}

function isTextBlock(value: unknown): value is TextBlock {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    "type" in (value as Record<string, unknown>) &&
    (value as Record<string, unknown>).type === "text" &&
    "text" in (value as Record<string, unknown>) &&
    typeof (value as Record<string, unknown>).text === "string"
  );
}

function isContentResult(
  value: unknown
): value is Record<string, unknown> & { content: unknown[] } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    "content" in (value as Record<string, unknown>) &&
    Array.isArray((value as Record<string, unknown>).content)
  );
}

/** Tracks kept lines' byte total so each drop or trim checks the budget in O(1). */
class KeptBody {
  readonly lines: ClassifiedLine[];
  readonly stats: SnapshotTruncationStats;
  private readonly maxBytes: number;
  private readonly kind: SnapshotKind | undefined;
  private keptBytes = 0;
  private keptCount = 0;

  constructor(
    lines: ClassifiedLine[],
    stats: SnapshotTruncationStats,
    maxBytes: number,
    kind: SnapshotKind | undefined
  ) {
    this.lines = lines;
    this.stats = stats;
    this.maxBytes = maxBytes;
    this.kind = kind;
    for (const line of lines) {
      this.keptBytes += line.bytes;
      this.keptCount++;
    }
  }

  drop(line: ClassifiedLine): void {
    line.keep = false;
    this.keptBytes -= line.bytes;
    this.keptCount--;
  }

  retext(line: ClassifiedLine, text: string): void {
    const bytes = utf8Bytes(text);
    this.keptBytes += bytes - line.bytes;
    line.text = text;
    line.bytes = bytes;
  }

  fits(): boolean {
    return this.totalBytes() <= this.maxBytes;
  }

  assemble(): SnapshotTruncationResult {
    const body = this.bodyText();
    const notice = this.notice();
    const text = body.length > 0 ? `${body}\n\n${notice}` : notice;
    return this.result(text);
  }

  hardCap(): SnapshotTruncationResult {
    const notice = this.notice();
    const noticeBytes = utf8Bytes(notice);
    if (noticeBytes >= this.maxBytes) {
      return this.result(sliceUtf8(notice, this.maxBytes));
    }
    const body = this.bodyText();
    const separator = body.length > 0 ? "\n\n" : "";
    const budget = Math.max(0, this.maxBytes - noticeBytes - separator.length);
    const clipped = sliceUtf8(body, budget);
    return this.result(clipped ? `${clipped}${separator}${notice}` : notice);
  }

  private totalBytes(): number {
    const bodyBytes =
      this.keptCount > 0 ? this.keptBytes + this.keptCount - 1 : 0;
    const noticeBytes = utf8Bytes(this.notice());
    return bodyBytes > 0 ? bodyBytes + 2 + noticeBytes : noticeBytes;
  }

  private bodyText(): string {
    return this.lines
      .filter((line) => line.keep)
      .map((line) => line.text)
      .join("\n");
  }

  private notice(): string {
    return formatTruncationNotice(this.stats, this.kind);
  }

  private result(text: string): SnapshotTruncationResult {
    return {
      text,
      truncated: true,
      stats: { ...this.stats, finalBytes: utf8Bytes(text) },
    };
  }
}

function parseSections(text: string): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let current: ParsedSection = { title: null, noisy: false, lines: [] };
  for (const line of text.split("\n")) {
    const match = SECTION_HEADING_PATTERN.exec(line.trim());
    const title = match?.[1] ?? match?.[2];
    if (title !== undefined) {
      if (current.lines.length > 0 || current.title !== null) {
        sections.push(current);
      }
      current = {
        title: title.trim(),
        noisy: NOISY_SECTION_PATTERN.test(title.trim()),
        lines: [line],
      };
      continue;
    }
    current.lines.push(line);
  }
  if (current.lines.length > 0 || current.title !== null) {
    sections.push(current);
  }
  return sections;
}

function classifyLine(line: string, index: number): LineKind {
  if (HEADER_LINE_PATTERN.test(line)) {
    return "header";
  }
  if (REF_PATTERN.test(line)) {
    if (INTERACTIVE_ROLE_PATTERN.test(line)) {
      return "interactive";
    }
    return STATIC_ROLE_PATTERN.test(line) ? "static" : "interactive";
  }
  if (index === 0 && line.trim().length > 0) {
    return "header";
  }
  return "static";
}

function normalizeForRepetition(line: string): string {
  return line.trim().replaceAll(REF_TOKENS, "<ref>");
}

function collapseRepetitions(
  lines: ClassifiedLine[],
  stats: SnapshotTruncationStats
): ClassifiedLine[] {
  const result: ClassifiedLine[] = [];
  let index = 0;
  while (index < lines.length) {
    const item = lines[index]!;
    if (item.kind !== "static" || item.text.trim() === "") {
      result.push(item);
      index++;
      continue;
    }
    const key = normalizeForRepetition(item.text);
    let end = index + 1;
    while (
      end < lines.length &&
      lines[end]!.kind === "static" &&
      normalizeForRepetition(lines[end]!.text) === key
    ) {
      end++;
    }
    const runLength = end - index;
    if (runLength >= 3) {
      result.push(item);
      stats.droppedRepetitiveLines += runLength - 1;
      index = end;
      continue;
    }
    for (let cursor = index; cursor < end; cursor++) {
      result.push(lines[cursor]!);
    }
    index = end;
  }
  return result;
}

function applyTier1(
  text: string,
  stats: SnapshotTruncationStats
): ClassifiedLine[] {
  const keptLines: ClassifiedLine[] = [];
  let lineId = 0;
  for (const section of parseSections(text)) {
    if (section.noisy) {
      stats.droppedSections.push(section.title ?? "diagnostics");
      stats.droppedNoisyLines += section.lines.length;
      continue;
    }
    for (const line of section.lines) {
      keptLines.push({
        id: lineId,
        text: line,
        bytes: utf8Bytes(line),
        kind: classifyLine(line, lineId),
        keep: true,
      });
      lineId++;
    }
  }
  const deduplicated = collapseRepetitions(keptLines, stats);
  const interactiveCount = deduplicated.filter(
    (line) => line.kind === "interactive"
  ).length;
  stats.totalInteractiveRefs = interactiveCount;
  stats.keptInteractiveRefs = interactiveCount;
  return deduplicated;
}

function applyTier2(body: KeptBody): boolean {
  const { lines, stats } = body;
  for (const line of lines) {
    if (line.keep && line.kind === "static" && line.text.length > 120) {
      body.retext(line, trimLine(line.text, 120));
      stats.shortenedStaticLines++;
    }
  }
  if (body.fits()) {
    return true;
  }
  const removable = lines
    .filter((line) => line.keep && line.kind === "static")
    .toSorted((a, b) => b.bytes - a.bytes || b.id - a.id);
  for (const line of removable) {
    body.drop(line);
    stats.droppedStaticLines++;
    if (body.fits()) {
      return true;
    }
  }
  return false;
}

function applyTier3(body: KeptBody): boolean {
  const { lines, stats } = body;
  for (const line of lines) {
    if (line.keep && line.kind === "interactive" && line.text.length > 160) {
      body.retext(line, trimLine(line.text, 160));
    }
  }
  if (body.fits()) {
    return true;
  }
  const interactive = lines
    .filter((line) => line.keep && line.kind === "interactive")
    .toReversed();
  for (const line of interactive) {
    body.drop(line);
    stats.keptInteractiveRefs--;
    stats.droppedInteractiveRefs++;
    if (body.fits()) {
      return true;
    }
  }
  return false;
}

function formatTruncationNotice(
  stats: SnapshotTruncationStats,
  kind?: SnapshotKind
): string {
  const parts: string[] = [];
  if (stats.droppedSections.length > 0) {
    parts.push(
      `dropped ${stats.droppedSections.length} noisy section(s) (${stats.droppedSections.join(", ")})`
    );
  }
  if (stats.droppedRepetitiveLines > 0) {
    parts.push(`collapsed ${stats.droppedRepetitiveLines} repetitive line(s)`);
  }
  if (stats.droppedStaticLines > 0) {
    parts.push(`dropped ${stats.droppedStaticLines} static text line(s)`);
  } else if (stats.shortenedStaticLines > 0) {
    parts.push(`shortened ${stats.shortenedStaticLines} static text line(s)`);
  }
  parts.push(formatInteractiveSummary(stats));
  const guidance =
    kind === "desktop"
      ? "Narrow the next snapshot with app, windowId, interactiveOnly: true, or compact: true."
      : kind === "browser"
        ? "Narrow the next snapshot by omitting verbose or focusing on a smaller page section."
        : "Narrow the next snapshot to a specific section or window.";
  return `[Snapshot truncated to fit budget: ${parts.join("; ")}. ${guidance}]`;
}

function formatInteractiveSummary(stats: SnapshotTruncationStats): string {
  if (stats.droppedInteractiveRefs > 0) {
    return `kept ${stats.keptInteractiveRefs} of ${stats.totalInteractiveRefs} interactive refs (dropped ${stats.droppedInteractiveRefs})`;
  }
  if (stats.totalInteractiveRefs > 0) {
    return `kept all ${stats.keptInteractiveRefs} interactive refs`;
  }
  return "trimmed to fit byte budget";
}

function trimLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) {
    return line;
  }
  let end = maxChars - 3;
  const last = line.codePointAt(end - 1) ?? 0;
  if (last >= 0xd8_00 && last <= 0xdb_ff) {
    end--;
  }
  return `${line.slice(0, Math.max(0, end))}...`;
}

function sliceUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0 || value.length === 0) {
    return "";
  }
  if (utf8Bytes(value) <= maxBytes) {
    return value;
  }
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const safeEnd = adjustSurrogateEnd(value, mid);
    if (utf8Bytes(value.slice(0, safeEnd)) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return value.slice(0, adjustSurrogateEnd(value, low));
}

function adjustSurrogateEnd(value: string, end: number): number {
  if (end <= 0 || end >= value.length) {
    return Math.max(0, Math.min(end, value.length));
  }
  const code = value.codePointAt(end - 1) ?? 0;
  return code >= 0xd8_00 && code <= 0xdb_ff ? end - 1 : end;
}
