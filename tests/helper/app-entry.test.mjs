import assert from "node:assert/strict";

import { test } from "vite-plus/test";

const { linuxDesktopEntry } = await import("../../src/helper/app-entry.ts");

test("the Linux app entry opens links with an exactly quoted helper path", () => {
  const entry = linuxDesktopEntry(
    '/home/a "b" $c 100%/hither',
    "/i/hither.png"
  );
  assert.match(
    entry,
    /^Exec="\/home\/a \\\\"b\\\\" \\\\\$c 100%%\/hither" open %u$/m
  );
  assert.match(entry, /^MimeType=x-scheme-handler\/hither;$/m);
});
