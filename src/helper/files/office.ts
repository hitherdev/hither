import { posix } from "node:path";

import type { OfficeFormat } from "./binary";
import { decodeCursor, encodeCursor } from "./completeness";
import { attribute, elements, textRuns } from "./xml";
import { unzipOffice } from "./zip";

function xmlEntry(entries: Map<string, Buffer>, name: string): string {
  const bytes = entries.get(name);
  if (!bytes) {
    throw new Error("office_archive_invalid");
  }
  return bytes.toString("utf-8");
}
export function officeText(
  bytes: Buffer,
  format: OfficeFormat,
  args: Record<string, unknown>
) {
  const entries = unzipOffice(bytes);
  const blocks =
    format === "xlsx"
      ? workbook(entries, args.sheet)
      : documentBlocks(entries, format);
  return { ...officePage(blocks, args), format, scannedBytes: bytes.length };
}
function officeOffset(args: Record<string, unknown>): number {
  const offset = args.cursor
    ? Number(decodeCursor(args.cursor).officeOffset)
    : Number(args.offset ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("invalid_cursor");
  }
  return offset;
}
function officePage(blocks: string[], args: Record<string, unknown>) {
  const offset = officeOffset(args);
  const limit = Number(args.limit ?? Number.MAX_SAFE_INTEGER);
  const output: string[] = [];
  let position = offset;
  let length = 0;
  while (position < blocks.length && position - offset < limit) {
    const block = blocks[position];
    if (block === undefined) {
      break;
    }
    const size = Buffer.byteLength(block) + 1;
    if (length + size > 1_000_000) {
      break;
    }
    output.push(block);
    length += size;
    position++;
  }
  if (position === offset && position < blocks.length) {
    throw new Error("office_row_too_large");
  }
  const more = position < blocks.length;
  return {
    content: output.join("\n"),
    status: more ? ("partial" as const) : ("complete" as const),
    skipped: [],
    ...(more ? { cursor: encodeCursor({ officeOffset: position }) } : {}),
  };
}
function workbook(entries: Map<string, Buffer>, selected: unknown): string[] {
  const shared = entries.get("xl/sharedStrings.xml")?.toString("utf-8") ?? "";
  const strings = elements(shared, "si").map((item) => textRuns(item, "t"));
  const relations = xmlEntry(entries, "xl/_rels/workbook.xml.rels");
  const targets = new Map(
    [...relations.matchAll(/<Relationship\s[^>]*\/?>/g)].map((match) => [
      attribute(match[0], "Id"),
      attribute(match[0], "Target"),
    ])
  );
  const sheets = [
    ...xmlEntry(entries, "xl/workbook.xml").matchAll(/<sheet\s[^>]*\/?>/g),
  ];
  const rows: string[] = [];
  let found = selected === undefined;
  let totalBytes = 0;
  for (const [index, match] of sheets.entries()) {
    const name = attribute(match[0], "name");
    if (selected !== undefined && selected !== name) {
      continue;
    }
    found = true;
    const target =
      targets.get(attribute(match[0], "r:id")) ??
      `worksheets/sheet${index + 1}.xml`;
    const path = worksheetPath(target);
    for (const block of worksheetRows(entries, path, name, strings)) {
      totalBytes += Buffer.byteLength(block);
      if (totalBytes > 20_000_000) {
        throw new Error("office_archive_limit");
      }
      rows.push(block);
    }
  }
  if (!found) {
    throw new Error("office_sheet_not_found");
  }
  return rows;
}
function worksheetPath(target: string): string {
  return target.startsWith("/")
    ? target.slice(1)
    : posix.normalize(posix.join("xl", target));
}
function cellText(cell: string, strings: string[]): string {
  const value = textRuns(cell, "v");
  const type = attribute(cell, "t");
  if (type === "s") {
    return strings[Number(value)] ?? "";
  }
  if (type === "inlineStr") {
    return textRuns(cell, "t");
  }
  return value;
}
function* worksheetRows(
  entries: Map<string, Buffer>,
  path: string,
  name: string,
  strings: string[]
) {
  const rows = elements(xmlEntry(entries, path), "row");
  if (!rows.length) {
    yield name;
    return;
  }
  for (const [index, row] of rows.entries()) {
    const text = spreadsheetRow(row, strings);
    yield index === 0 ? `${name}\n${text}` : text;
  }
}
function spreadsheetRow(row: string, strings: string[]): string {
  const values: string[] = [];
  let bytes = 0;
  for (const cell of elements(row, "c")) {
    const reference = /^[A-Z]+/u.exec(attribute(cell, "r"))?.[0] ?? "";
    let column = 0;
    for (const letter of reference) {
      column = column * 26 + letter.codePointAt(0)! - 64;
    }
    if (column > 16_384) {
      throw new Error("office_archive_invalid");
    }
    const text = cellText(cell, strings);
    bytes += Buffer.byteLength(text);
    if (bytes > 1_000_000) {
      throw new Error("office_row_too_large");
    }
    values[column ? column - 1 : values.length] = text;
  }
  return values.join("\t");
}
function documentBlocks(
  entries: Map<string, Buffer>,
  format: "docx" | "pptx"
): string[] {
  if (format === "pptx") {
    return presentationSlides(entries).map(
      (name, index) =>
        `Slide ${index + 1}\n${elements(xmlEntry(entries, name), "a:p")
          .map((p) => textRuns(p, "a:t"))
          .join("\n")}`
    );
  }
  const document = xmlEntry(entries, "word/document.xml");
  return elements(document, "w:tbl|w:p").map((block) =>
    block.startsWith("<w:tbl") ? markdownTable(block) : textRuns(block, "w:t")
  );
}
function presentationSlides(entries: Map<string, Buffer>): string[] {
  const relations = elements(
    xmlEntry(entries, "ppt/_rels/presentation.xml.rels"),
    "Relationship"
  );
  const targets = new Map(
    relations.map((relation) => [
      attribute(relation, "Id"),
      attribute(relation, "Target"),
    ])
  );
  const presentation = xmlEntry(entries, "ppt/presentation.xml");
  return elements(presentation, "p:sldId").map((slide) => {
    const target = targets.get(attribute(slide, "r:id"));
    if (!target) {
      throw new Error("office_archive_invalid");
    }
    return target.startsWith("/")
      ? target.slice(1)
      : posix.normalize(posix.join("ppt", target));
  });
}
function markdownTable(xml: string): string {
  const rows = elements(xml, "w:tr").map((row) =>
    elements(row, "w:tc").map((cell) =>
      textRuns(cell, "w:t").replaceAll("|", "\\|").replaceAll("\n", " ")
    )
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  const lines = rows.map(
    (row) =>
      `| ${Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ")} |`
  );
  if (lines.length) {
    lines.splice(
      1,
      0,
      `| ${Array.from({ length: width }, () => "---").join(" | ")} |`
    );
  }
  return lines.join("\n");
}
