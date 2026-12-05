// The Windows service runs a copy of the helper from runtime/hither-<digest>/,
// which has no npm beside it. Tool installs and bundled MCPs must still find
// Node and npm in the installer's private runtime (HITHER_RUNTIME_DIR).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

import {
  runtimeDirectory,
  runtimeNode,
  runtimeNpm,
} from "../../src/helper/plugins/command.ts";

test("windows runtime resolution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-windows-runtime-"));
  const realPlatform = process.platform;
  const realExecPath = process.execPath;
  const realRuntimeDir = process.env.HITHER_RUNTIME_DIR;
  try {
    const runtime = join(directory, "runtime/node-v26-win-x64");
    const npmCli = join(runtime, "node_modules/npm/bin/npm-cli.js");
    await mkdir(join(runtime, "node_modules/npm/bin"), { recursive: true });
    await writeFile(npmCli, "// fixture");
    await writeFile(join(runtime, "node.exe"), "");
    const copied = join(directory, "runtime/hither-0123456789abcdef");
    await mkdir(copied, { recursive: true });

    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.execPath = join(copied, "hither.exe");
    process.env.HITHER_RUNTIME_DIR = runtime;

    assert.equal(runtimeDirectory(), runtime);
    assert.equal(runtimeNode(), join(runtime, "node.exe"));
    assert.deepEqual(
      runtimeNpm(),
      {
        executable: join(runtime, "node.exe"),
        args: [npmCli],
      },
      "Windows tool installs run npm-cli.js from HITHER_RUNTIME_DIR with node.exe"
    );

    // An empty HITHER_RUNTIME_DIR falls back to process.execPath's directory.
    process.env.HITHER_RUNTIME_DIR = "";
    process.execPath = join(runtime, "node.exe");
    assert.equal(runtimeDirectory(), runtime);
    assert.deepEqual(runtimeNpm(), {
      executable: join(runtime, "node.exe"),
      args: [npmCli],
    });
  } finally {
    Object.defineProperty(process, "platform", {
      value: realPlatform,
      configurable: true,
    });
    process.execPath = realExecPath;
    if (realRuntimeDir === undefined) {
      delete process.env.HITHER_RUNTIME_DIR;
    } else {
      process.env.HITHER_RUNTIME_DIR = realRuntimeDir;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
