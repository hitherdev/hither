// Installs, updates and rolls back real compiled helpers from a local
// release server, signed with a key generated for this run.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { signedLatest } from "../../scripts/publish-release.mjs";

const run = async (file, args, options) =>
  (await promisify(execFile)(file, args, { encoding: "utf-8", ...options }))
    .stdout;
if (process.platform === "win32" || process.platform === "darwin") {
  throw new Error("Run this test on Linux; Mac releases are signed apps");
}
const target = `${process.platform}-${process.arch}`;
const archive = `hither-${target}.tar.gz`;
const directory = await mkdtemp(join(tmpdir(), "hither-installer-"));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rawKey = publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-32)
  .toString("base64");
const privatePem = privateKey.export({ format: "pem", type: "pkcs8" });

// One folder per published version, served as /downloads/<version>/<file>.
let latest = "";
const server = createServer((request, response) => {
  serve(request, response).catch(() => response.writeHead(500).end());
});
async function serve(request, response) {
  const path = new URL(request.url ?? "/", "http://fixture").pathname;
  const file =
    path === "/downloads/latest.json"
      ? null
      : /^\/downloads\/(\d+\.\d+\.\d+)\/([\w.-]+)$/.exec(path);
  if (path === "/downloads/latest.json") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(latest);
    return;
  }
  if (file && existsSync(join(directory, "releases", file[1], file[2]))) {
    const bytes = await readFile(join(directory, "releases", file[1], file[2]));
    response.writeHead(200, { "content-length": bytes.length });
    response.end(bytes);
    return;
  }
  response.writeHead(404).end();
}
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;

async function build(version) {
  const out = join(directory, "build", version);
  execFileSync(
    process.execPath,
    [
      "scripts/build-helper.mjs",
      "--version",
      version,
      "--origin",
      origin,
      "--archive",
      "--out",
      out,
    ],
    {
      env: { ...process.env, HITHER_RELEASE_PUBLIC_KEY: rawKey },
      stdio: "pipe",
    }
  );
  const folder = join(directory, "releases", version);
  await mkdir(folder, { recursive: true });
  await copyFile(join(out, archive), join(folder, archive));
  return folder;
}
async function publish(version, previous) {
  ({ latest } = await signedLatest(
    join(directory, "releases", version),
    privatePem,
    previous
  ));
}
/** A release built only for some other computer. */
async function buildElsewhere(version) {
  const folder = join(directory, "releases", version);
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "release.json"),
    JSON.stringify({ version, origin, target: "win32-x64" })
  );
  execFileSync("tar", [
    "-czf",
    join(folder, "hither-win32-x64.tar.gz"),
    "-C",
    folder,
    "./release.json",
  ]);
}

const home = join(directory, "home");
const state = join(directory, "state");
const env = {
  ...process.env,
  HOME: home,
  HITHER_URL: origin,
  HITHER_STATE_DIR: state,
  HITHER_NO_TRAY: "1",
};
const root = () =>
  join(
    home,
    ".local/share/hither",
    createHash("sha256").update(origin).digest("hex").slice(0, 12)
  );
let helper;
try {
  await build("1.0.0");
  await build("1.0.1");
  // The latest release skipped this target, so 1.0.0 is still its newest.
  await buildElsewhere("1.0.2");
  await buildElsewhere("1.0.3");
  await publish("1.0.0");
  await publish("1.0.2", latest);
  await publish("1.0.3", latest);
  await mkdir(home);
  const installed = await run("/bin/bash", [resolve("public/install.sh")], {
    env,
    timeout: 120_000,
  });
  assert.match(installed, /Installing the Hither helper 1\.0\.0/);
  assert.equal(
    await readlink(join(root(), "current")),
    "releases/1.0.0",
    "setup points current at the verified release"
  );
  const launcher = (await readdir(join(home, ".local/bin"))).find((name) =>
    name.startsWith("hither")
  );
  const launch = join(home, ".local/bin", launcher);
  assert.match(
    await run(launch, ["--version"], { env }),
    /version 1\.0\.0$/m,
    "the launcher runs the installed helper with no runtime on PATH"
  );
  assert.ok(
    existsSync(join(root(), "current/tools/chrome-devtools-mcp")) &&
      existsSync(join(root(), "current/tools/agent-desktop/bin")),
    "the release carries its pinned tools"
  );

  const skipped = latest;
  // A tampered manifest is refused, and nothing is staged.
  await publish("1.0.1");
  const genuine = latest;
  const parsed = JSON.parse(genuine);
  latest = JSON.stringify({
    ...parsed,
    manifest: parsed.manifest.replace(
      /"sha256":"([0-9a-f])/,
      (_, digit) => `"sha256":"${digit === "0" ? "1" : "0"}`
    ),
  });
  helper = spawn(join(root(), "current/hither"), ["run"], {
    env: { ...env, HITHER_SERVICE_MANAGED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  helper.stdout.on("data", (chunk) => (log += chunk));
  helper.stderr.on("data", (chunk) => (log += chunk));
  const cli = async (args) =>
    await run(join(root(), "current/hither"), args, { env });
  for (
    let i = 0;
    i < 100 && !existsSync(join(state, "local-control.json"));
    i++
  ) {
    await new Promise((done) => setTimeout(done, 100));
  }
  await assert.rejects(cli(["update"]), /release_signature_invalid/);
  latest = skipped;
  assert.match(await cli(["update"]), /up to date/);
  assert.ok(!existsSync(join(root(), "releases/1.0.1")), "nothing staged");

  // The signed release downloads, verifies, self-checks and stages beside
  // the running one; current moves only when the helper applies it.
  latest = genuine;
  assert.match(await cli(["update"]), /An update is ready/);
  assert.ok(existsSync(join(root(), "releases/1.0.1/.verified")));
  assert.equal(await readlink(join(root(), "current")), "releases/1.0.0");
  helper.kill();
  await once(helper, "exit");
  helper = undefined;

  // A release that started once and never connected is rolled back on its
  // second start.
  execFileSync("ln", ["-sfn", "releases/1.0.1", join(root(), "current")]);
  await writeFile(
    join(state, "update-pending.json"),
    JSON.stringify({ previous: "1.0.0", next: "1.0.1", attempted: true })
  );
  const second = spawn(join(root(), "current/hither"), ["run"], {
    env: { ...env, HITHER_SERVICE_MANAGED: "1" },
    stdio: "ignore",
  });
  const [code] = await once(second, "exit");
  assert.equal(code, 1, "the service restarts the helper after rollback");
  assert.equal(await readlink(join(root(), "current")), "releases/1.0.0");
  assert.ok(!existsSync(join(state, "update-pending.json")));
  assert.match(
    await readFile(join(state, "update-result.json"), "utf-8"),
    /rolled_back/
  );
  // Reinstalling over a live older helper that no service manages, with an
  // automatic update still unsettled: the new release must end up running.
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({ url: origin, deviceId: "d", name: "Old", token: "t" })
  );
  helper = spawn(join(root(), "current/hither"), ["run"], {
    env,
    stdio: "ignore",
  });
  const status = async () => JSON.parse(await cli(["status"]));
  const answers = async (version) => {
    for (let i = 0; i < 100; i++) {
      const current = await status().catch(() => null);
      if (current?.appVersion === version && current.pid) {
        return current;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Hither ${version} never answered`);
  };
  const old = await answers("1.0.0");
  await writeFile(
    join(state, "update-pending.json"),
    JSON.stringify({ previous: "1.0.0", next: "1.0.1", attempted: true })
  );
  // Only the service manager is a stand-in: it starts what the unit names.
  const shims = join(directory, "shims");
  await mkdir(shims);
  await writeFile(
    join(shims, "systemctl"),
    `#!/bin/sh
[ "$2" = restart ] || exit 0
HITHER_SERVICE_MANAGED=1 setsid "${join(root(), "current/hither")}" run >/dev/null 2>&1 &
`,
    { mode: 0o755 }
  );
  await writeFile(join(shims, "loginctl"), "#!/bin/sh\n", { mode: 0o755 });
  await run("/bin/bash", [resolve("public/install.sh")], {
    env: { ...env, PATH: `${shims}:${process.env.PATH}` },
    timeout: 120_000,
  });
  const taken = await answers("1.0.1");
  try {
    assert.notEqual(taken.pid, old.pid);
    assert.notEqual(helper.exitCode, null, "the old helper has exited");
    helper = undefined;
    assert.equal(await readlink(join(root(), "current")), "releases/1.0.1");
    assert.ok(!existsSync(join(state, "update-pending.json")));
  } finally {
    process.kill(taken.pid);
  }
  console.log(
    "PASS: setup installs a verified compiled release; updates refuse a bad signature, stage a signed release beside the running one, roll back a release that never connected, and reinstalling replaces a live older helper for good"
  );
} finally {
  if (helper?.exitCode === null) {
    helper.kill();
    await once(helper, "exit");
  }
  server.close();
  await rm(directory, { recursive: true, force: true });
}
