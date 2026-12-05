import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  rm,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "hither-no-node-"));
const bin = join(directory, "tools");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
try {
  await mkdir(bin);
  for (const name of [
    "bash",
    "shasum",
    "cut",
    "awk",
    "uname",
    "mkdir",
    "cp",
    "mv",
    "tar",
    "gzip",
    "chmod",
    "mktemp",
    "rm",
    "dirname",
    "basename",
    "readlink",
    "perl",
    "env",
  ]) {
    await symlink(
      execFileSync("/usr/bin/which", [name], { encoding: "utf-8" }).trim(),
      join(bin, name)
    );
  }
  const realCurl = execFileSync("/usr/bin/which", ["curl"], {
    encoding: "utf-8",
  }).trim();
  const daemon = resolve("dist/public/hither-daemon.mjs");
  const sums = resolve("dist/public/checksums.json");
  await writeFile(
    join(bin, "curl"),
    `#!/bin/bash\nsource_file=''\noutput=''\nnext_output=false\nfor arg in "$@"; do\n if $next_output; then output="$arg"; next_output=false; fi\n case "$arg" in -o) next_output=true ;; */hither-daemon.mjs) source_file=${shellQuote(daemon)} ;; */checksums.json) source_file=${shellQuote(sums)} ;; esac\ndone\nif [ -n "$source_file" ]; then cp "$source_file" "$output"; else exec ${shellQuote(realCurl)} "$@"; fi\n`,
    { mode: 0o700 }
  );
  const servedInstaller = join(directory, "install.sh");
  await writeFile(
    servedInstaller,
    (await readFile("public/install.sh", "utf-8")).replace(
      "__HITHER_INSTALL_ORIGIN__",
      "https://installer.fixture.test"
    )
  );
  const result = execFileSync("/bin/bash", [servedInstaller], {
    env: {
      ...process.env,
      PATH: bin,
      HOME: directory,
      HITHER_URL: "",
      HITHER_STATE_DIR: join(directory, "state"),
    },
    encoding: "utf-8",
    timeout: 120_000,
  });
  assert.match(result, /No system Node installation is needed/);
  const repeated = execFileSync("/bin/bash", ["public/install.sh"], {
    env: {
      ...process.env,
      PATH: bin,
      HOME: directory,
      HITHER_URL: "https://installer.fixture.test",
      HITHER_STATE_DIR: join(directory, "state"),
    },
    encoding: "utf-8",
    timeout: 120_000,
  });
  assert.doesNotMatch(
    repeated,
    /Installing a private runtime/,
    "repeated setup reuses the verified private runtime"
  );
  const suffix = createHash("sha256")
    .update(join(directory, "state"))
    .digest("hex")
    .slice(0, 12);
  const launcher = join(directory, ".local/bin", `hither-${suffix}`);
  assert.ok(
    result.includes(`hither-${suffix}`),
    "printed command names this state directory's wrapper"
  );
  const launcherText = await readFile(launcher, "utf-8");
  const secondState = join(directory, "other-state");
  const second = execFileSync("/bin/bash", [servedInstaller], {
    env: {
      ...process.env,
      PATH: bin,
      HOME: directory,
      HITHER_URL: "",
      HITHER_STATE_DIR: secondState,
    },
    encoding: "utf-8",
    timeout: 120_000,
  });
  const secondSuffix = createHash("sha256")
    .update(secondState)
    .digest("hex")
    .slice(0, 12);
  assert.ok(
    second.includes(`hither-${secondSuffix}`),
    "second setup prints its own wrapper"
  );
  assert.equal(
    await readFile(launcher, "utf-8"),
    launcherText,
    "second state directory leaves the first wrapper untouched"
  );
  assert.match(launcherText, /HITHER_STATE_DIR=/);
  assert.match(
    launcherText,
    /runtime.*hither-.*hither/,
    "launcher uses the named runtime"
  );
  assert.match(
    launcherText,
    /HITHER_RUNTIME_DIR=/,
    "launcher preserves npm discovery"
  );
  assert.match(
    execFileSync("/bin/bash", [launcher], {
      env: { ...process.env, PATH: bin },
      encoding: "utf-8",
    }),
    /Usage: hither/
  );
  console.log(
    "PASS: fresh-home installer with Node absent from PATH downloads and verifies its private runtime and launches the daemon"
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
