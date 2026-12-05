import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { unzipOffice } from "../../src/helper/files/zip.ts";
import { officeZip } from "../support/office-fixtures.mjs";

test("Office ZIP refuses inflated-byte caps, entry caps, forged sizes, and malformed archives", () => {
  assert.throws(
    () => unzipOffice(officeZip({ bomb: Buffer.alloc(20_000_001) })),
    /office_archive_limit/,
    "inflated data exceeding the archive cap is refused"
  );
  assert.throws(
    () =>
      unzipOffice(
        officeZip(
          Object.fromEntries(
            Array.from({ length: 2001 }, (_, index) => [String(index), ""])
          )
        )
      ),
    /office_archive_limit/,
    "entry count exceeding the archive cap is refused"
  );
  assert.throws(
    () => unzipOffice(Buffer.from("broken")),
    /office_archive_invalid/,
    "malformed ZIP gets a stable archive error"
  );
  const forged = officeZip({ bomb: Buffer.alloc(100_000) });
  const central = forged.indexOf(Buffer.from([80, 75, 1, 2]));
  forged.writeUInt32LE(1, central + 24);
  assert.throws(
    () => unzipOffice(forged),
    /office_archive_invalid/,
    "actual inflation cannot exceed declared size"
  );
});
