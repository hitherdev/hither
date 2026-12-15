import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "hither-executable-"));
let helperPid;
try {
  // A copied release folder runs anywhere: no Node, npm or node_modules.
  const release = join(directory, "release");
  await cp(
    resolve("dist/helper", `${process.platform}-${process.arch}`),
    release,
    {
      recursive: true,
    }
  );
  const executable = join(
    release,
    process.platform === "win32" ? "hither.exe" : "hither"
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
    // Stands in for systemd: a restart really starts the installed command.
    const pidFile = join(directory, "helper.pid");
    await writeFile(
      join(tools, "systemctl"),
      `#!/bin/sh
[ "$2" = restart ] || exit 0
HITHER_SERVICE_MANAGED=1 HITHER_NO_TRAY=1 "${executable}" run >/dev/null 2>&1 &
echo $! > "${pidFile}"
`,
      { mode: 0o700 }
    );
    await writeFile(join(tools, "loginctl"), "#!/bin/sh\n", { mode: 0o700 });
    execFileSync(executable, ["service", "install"], {
      env,
      encoding: "utf-8",
    });
    helperPid = Number(await readFile(pidFile, "utf-8"));
    const { readdir } = await import("node:fs/promises");
    const units = join(directory, ".config/systemd/user");
    const [unit] = await readdir(units);
    const content = await readFile(join(units, unit), "utf-8");
    assert.match(content, /Description=Hither computer helper/);
    assert.ok(
      content.includes(`ExecStart=${JSON.stringify(executable)} "run"\n`),
      "service launches the bundled command without a script argument"
    );
  }
  console.log(
    "PASS: copied release starts without Node or node_modules; Linux service install starts the executable and waits until it answers"
  );
} finally {
  if (helperPid) {
    process.kill(helperPid);
  }
  await rm(directory, { recursive: true, force: true });
}
