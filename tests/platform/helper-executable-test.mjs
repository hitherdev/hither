import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "hither-executable-"));
try {
  const executable = join(
    directory,
    process.platform === "win32" ? "hither.exe" : "hither"
  );
  await copyFile(
    resolve(
      "dist/helper",
      process.platform === "win32" ? "hither.exe" : "hither"
    ),
    executable
  );
  const state = join(directory, "state");
  const tools = join(directory, "tools");
  await mkdir(state);
  await mkdir(tools);
  const env = {
    ...process.env,
    HOME: directory,
    HITHER_STATE_DIR: state,
    PATH: tools,
  };
  assert.match(
    execFileSync(executable, [], { env, encoding: "utf-8" }),
    /Usage: hither/
  );
  if (process.platform === "linux") {
    for (const name of ["systemctl", "loginctl"]) {
      await writeFile(join(tools, name), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
    }
    execFileSync(executable, ["service", "install"], {
      env,
      encoding: "utf-8",
    });
    const { readdir } = await import("node:fs/promises");
    const units = join(directory, ".config/systemd/user");
    const [unit] = await readdir(units);
    const content = await readFile(join(units, unit), "utf-8");
    assert.match(content, /Description=Hither computer helper/);
    assert.ok(
      content.includes(
        `ExecStart=${JSON.stringify(execFileSync(executable, ["service", "prepare"], { env, encoding: "utf-8" }).trim())} "run"\n`
      ),
      "service launches the bundled command without a script argument"
    );
  }
  console.log(
    "PASS: copied executable starts without Node or node_modules; Linux service uses executable arguments with fake service tools"
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
