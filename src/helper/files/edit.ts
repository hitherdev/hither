import { operations } from "../../shared/operations";
import type { AccessPolicy } from "../../shared/protocol";
import { checkFilePath } from "../policy";
import { maxContent, pathOf } from "../state";
import { readFile, realpath, stat, writeFile } from "./access";
import { officeFormat } from "./binary";

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      next.push(
        Math.min(
          (next[j] ?? 0) + 1,
          (row[j + 1] ?? 0) + 1,
          (row[j] ?? 0) + Number(a[i] !== b[j])
        )
      );
    }
    row = next;
  }
  return row[b.length] ?? 0;
}
const maxHintLines = 2000;
const maxHintCharacters = 64;
const hintLengthWindow = 32;

function hint(text: string, old: string): string {
  const needle = (old.split(/\r?\n/, 1)[0] ?? "").trim();
  const lines = text.split(/\r?\n/);
  let best = 0;
  let score = Infinity;
  let scored = 0;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === needle) {
      return lineHint(lines, index);
    }
    if (
      Math.abs(line.length - needle.length) > hintLengthWindow ||
      scored >= maxHintLines
    ) {
      continue;
    }
    scored++;
    const value = distance(
      needle.slice(0, maxHintCharacters),
      line.slice(0, maxHintCharacters)
    );
    if (value < score) {
      best = index;
      score = value;
    }
  }
  return lineHint(lines, best);
}

function lineHint(lines: string[], index: number): string {
  return `closest line ${index + 1}: ${(lines[index] ?? "").slice(0, 200)}`;
}

function diff(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  const count = 8;
  return [
    `@@ -${start + 1},${Math.min(count, a.length - start)} +${start + 1},${Math.min(count, b.length - start)} @@`,
    ...a.slice(start, start + count).map((line) => `-${line}`),
    ...b.slice(start, start + count).map((line) => `+${line}`),
  ]
    .join("\n")
    .slice(0, 4000);
}
export async function editText(
  input: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<unknown> {
  const args = operations["files.edit"].schema.parse(input);
  const requestedPath = pathOf(args.path);
  if (officeFormat(requestedPath)) {
    throw new Error("office_write_requires_base64");
  }
  const path = await realpath(requestedPath);
  const info = await stat(path);
  if (args.expectedMtime !== undefined && args.expectedMtime !== info.mtimeMs) {
    throw new Error("file_changed: modified since expectedMtime");
  }
  if (info.size > maxContent) {
    throw new Error("content_too_large");
  }
  const bytes = await readFile(path);
  const original = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  let text = original;
  const replacements = [];
  for (const [index, edit] of args.edits.entries()) {
    const matches = text.split(edit.oldText).length - 1;
    if (matches === 0) {
      throw new Error(
        `edit_no_match: edit ${index + 1}; ${hint(text, edit.oldText)}`
      );
    }
    if (!edit.replaceAll && matches !== 1) {
      throw new Error(
        `edit_multiple_matches: edit ${index + 1} has ${matches} matches; pass replaceAll or add context`
      );
    }
    text = text.split(edit.oldText).join(edit.newText);
    replacements.push(matches);
  }
  const size = Buffer.byteLength(text);
  if (size > maxContent) {
    throw new Error("content_too_large");
  }
  await checkFilePath(policy, path, "write");
  await writeFile(path, text);
  return {
    path,
    replacements,
    size,
    modifiedAt: (await stat(path)).mtimeMs,
    diff: diff(original, text),
  };
}
