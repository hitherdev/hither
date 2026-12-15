import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

assert.equal(process.platform, "win32", "Run this acceptance check on Windows");
const directory = await mkdtemp(join(tmpdir(), "hither-service-"));
const state = join(directory, "test person's state & files");
const previousState = process.env.HITHER_STATE_DIR;
const previousScript = process.argv[1];
const task = `hither-${createHash("sha256").update(state).digest("hex").slice(0, 12)}`;
const startedPids = new Set();
process.env.HITHER_STATE_DIR = state;
try {
  const modulePath = join(directory, "service.mjs");
  await bundleTest(
    {
      input: ["src/helper/service.ts"],
      platform: "node",
    },
    {
      format: "es",
      file: modulePath,
      codeSplitting: false,
    }
  );
  const helper = join(directory, "fixture helper.mjs");
  await writeFile(
    helper,
    `console.log(JSON.stringify({state:process.env.HITHER_STATE_DIR,pid:process.pid,args:process.argv.slice(2)})); console.error('fixture startup diagnostic'); setInterval(()=>{},1000);`
  );
  process.argv[1] = helper;
  const { serviceInstall } = await import(
    new URL(`file:///${modulePath.replaceAll("\\", "/")}`)
  );
  for (let generation = 0; generation < 2; generation++) {
    await serviceInstall();
    const deadline = Date.now() + 30_000;
    for (;;) {
      let logs = "";
      try {
        logs = await readFile(join(state, "daemon.log"), "utf-8");
      } catch {}
      const starts = logs
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"));
      if (starts.length > generation) {
        const started = JSON.parse(starts[generation]);
        startedPids.add(started.pid);
        console.log(
          `Helper generation ${generation} started with PID ${started.pid}`
        );
        assert.equal(started.state, state);
        assert.deepEqual(started.args, ["run"]);
        break;
      }
      if (Date.now() >= deadline) {
        console.error(`Restart generation ${generation}; helper stdout:`, logs);
        try {
          console.error(
            "Helper stderr:",
            await readFile(join(state, "daemon-error.log"), "utf-8")
          );
        } catch {}
        try {
          console.error(
            execFileSync(
              "schtasks",
              ["/Query", "/TN", task, "/V", "/FO", "LIST"],
              { encoding: "utf-8" }
            )
          );
        } catch {}
      }
      assert.ok(
        Date.now() < deadline,
        "Scheduled task never started the helper; inspect task result and startup logs"
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  assert.match(
    await readFile(join(state, "daemon-error.log"), "utf-8"),
    /fixture startup diagnostic/
  );
  // Windows itself must hand a clicked link to the registered helper.
  const entryPath = join(directory, "entry.mjs");
  await bundleTest(
    {
      ...virtualEntry(
        'export { windowsEntryScript } from "./src/helper/app-entry.ts"; export { setupLink } from "./src/helper/local-protocol.ts";'
      ),
      platform: "node",
    },
    { format: "es", file: entryPath, codeSplitting: false }
  );
  const { setupLink, windowsEntryScript } = await import(
    new URL(`file:///${entryPath.replaceAll("\\", "/")}`)
  );
  const opened = join(directory, "opened.txt");
  const stub = join(directory, "stub.js");
  await writeFile(
    stub,
    `require("node:fs").writeFileSync(${JSON.stringify(opened)}, JSON.stringify(process.argv.slice(2)));`
  );
  const opener = join(directory, "it's hither.exe");
  execFileSync("bun", ["build", stub, "--compile", "--outfile", opener]);
  const powershell = (script) =>
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf-8" }
    ).trim();
  powershell(windowsEntryScript(opener, join(directory, "hither.ico")));
  try {
    const link = "hither://connect?code=C-ABCDEF123456";
    powershell(`Start-Process '${link}'`);
    const linkDeadline = Date.now() + 30_000;
    let received = "";
    while (!received && Date.now() < linkDeadline) {
      received = await readFile(opened, "utf-8").catch(() => "");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const [verb, receivedLink, ...rest] = JSON.parse(received || "[]");
    assert.deepEqual([verb, rest], ["open", []]);
    // Windows may rewrite the link, so check the helper still accepts it.
    assert.equal(
      setupLink.exec(receivedLink)?.groups.code,
      "C-ABCDEF123456",
      receivedLink
    );
    assert.equal(
      powershell(
        "Test-Path (Join-Path ([Environment]::GetFolderPath('Programs')) 'Hither.lnk')"
      ),
      "True"
    );
  } finally {
    powershell(
      "Remove-Item -Recurse 'HKCU:\\Software\\Classes\\hither'; Remove-Item (Join-Path ([Environment]::GetFolderPath('Programs')) 'Hither.lnk')"
    );
  }
  console.log(
    "PASS: real Windows scheduled task starts, retains isolated state, logs errors, and restarts on reinstall; hither:// links and the Start menu open the helper"
  );
} finally {
  for (const action of ["/End", "/Delete"]) {
    try {
      execFileSync(
        "schtasks",
        [action, "/TN", task, ...(action === "/Delete" ? ["/F"] : [])],
        { stdio: "ignore", timeout: 15_000 }
      );
    } catch {}
  }
  // Stop the fixture processes we spawned so open log handles cannot stall cleanup.
  for (const pid of startedPids) {
    try {
      process.kill(pid);
    } catch {}
  }
  process.argv[1] = previousScript;
  if (previousState === undefined) {
    delete process.env.HITHER_STATE_DIR;
  } else {
    process.env.HITHER_STATE_DIR = previousState;
  }
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 250,
  });
}
