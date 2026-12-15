import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { test } from "vite-plus/test";

// Setup has already replaced the program by the time it pairs. A refused code
// must not leave the previous version running in the background.
test.skipIf(process.platform !== "linux")(
  "a refused setup code still starts the installed helper, then fails",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "hither-install-script-"));
    const file = `hither-linux-${process.arch}.tar.gz`;
    const release = join(directory, "release");
    const state = join(directory, "state");
    await mkdir(release);
    await mkdir(state);
    await writeFile(join(state, "device.json"), "{}");
    await writeFile(
      join(release, "hither"),
      `#!/bin/sh
[ "$1" = --version ] && exit 0
echo "$*" >> "$HITHER_STATE_DIR/calls"
[ "$1" != pair ]
`,
      { mode: 0o755 }
    );
    execFileSync("tar", ["-czf", join(directory, file), "-C", release, "."]);
    const archive = await readFile(join(directory, file));
    const manifest = JSON.stringify({
      version: "1.0.0",
      targets: {
        [`linux-${process.arch}`]: {
          file,
          sha256: createHash("sha256").update(archive).digest("hex"),
        },
      },
    });
    const server = createServer((request, response) =>
      response.end(
        request.url === "/downloads/latest.json"
          ? JSON.stringify({ manifest })
          : archive
      )
    );
    try {
      await new Promise((done) => {
        server.listen(0, "127.0.0.1", done);
      });
      const code = await new Promise((done) => {
        execFile(
          "/bin/bash",
          [resolve("public/install.sh"), "E64C4F7512BC"],
          {
            env: {
              PATH: process.env.PATH,
              HOME: join(directory, "home"),
              HITHER_STATE_DIR: state,
              HITHER_URL: `http://127.0.0.1:${server.address().port}`,
            },
          },
          (error) => done(error?.code ?? 0)
        );
      });
      assert.deepEqual(
        (await readFile(join(state, "calls"), "utf-8")).trim().split("\n"),
        ["pair E64C4F7512BC", "service install"]
      );
      assert.equal(code, 1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
);
