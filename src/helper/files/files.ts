import { dirname } from "node:path";

import type { AccessPolicy } from "../../shared/protocol";
import { maxContent, pathOf, stringOf } from "../state";
import { stat, writeFile, mkdir } from "./access";
import { officeFormat } from "./binary";
import { editText } from "./edit";
import { listDirectory, fileStat } from "./query";
import { readPage } from "./read";
import { searchFiles } from "./search";

async function writeText(args: Record<string, unknown>): Promise<unknown> {
  const path = pathOf(args.path);
  if (officeFormat(path) && args.encoding !== "base64") {
    throw new Error("office_write_requires_base64");
  }
  const raw = stringOf(args.content, "content");
  if (
    args.encoding === "base64" &&
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      raw
    )
  ) {
    throw new Error("invalid_base64");
  }
  const content = Buffer.from(
    raw,
    args.encoding === "base64" ? "base64" : "utf-8"
  );
  if (Buffer.byteLength(content) > maxContent) {
    throw new Error("content_too_large; use transfer action upload");
  }
  await mkdir(dirname(path), { recursive: true });
  const created = await fileMissing(path);
  await writeFile(path, content);
  return {
    path,
    bytes: Buffer.byteLength(content),
    created,
    replaced: !created,
  };
}

export const fileOperations = new Map<
  string,
  (args: Record<string, unknown>, policy?: AccessPolicy) => Promise<unknown>
>([
  ["files.read", readPage],
  ["files.list", listDirectory],
  ["files.stat", fileStat],
  ["files.search", searchFiles],
  ["files.write", writeText],
  ["files.edit", editText],
]);

async function fileMissing(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return true;
    }
    throw error;
  }
}
