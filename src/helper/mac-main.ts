import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

// This entry stays a small host seam for a later AppKit launcher.
if (process.env.HITHER_UPDATER !== "1") {
  const configuration = z
    .object({
      origin: z.url(),
      version: z.string().regex(/^\d+\.\d+\.\d+$/),
    })
    .parse(
      JSON.parse(
        await readFile(
          join(dirname(process.execPath), "../Resources/release.json"),
          "utf-8"
        )
      )
    );
  process.env.HITHER_URL = configuration.origin;
  process.env.HITHER_APP_VERSION = configuration.version;
  process.env.HITHER_RUNTIME_DIR = join(
    dirname(process.execPath),
    "../Resources/runtime/bin"
  );
}
await import("./main");
