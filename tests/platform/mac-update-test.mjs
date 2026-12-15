// A signed Mac app running as a launchd service updates itself to a newer
// release from a local server, as someone choosing Restart to update does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createReadStream, statSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { signedLatest } from "../../scripts/publish-release.mjs";
import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

if (process.platform !== "darwin") {
  throw new Error("Run this test on a Mac that can sign a release");
}
const directory = await realpath(
  await mkdtemp(join(tmpdir(), "hither-update-"))
);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const archive = `Hither-mac-${process.arch}.zip`;
const releases = join(directory, "releases");
let latest;
const server = createServer((request, response) => {
  const send = (status, body) => response.writeHead(status).end(body);
  if (request.url === "/downloads/latest.json" && latest) {
    send(200, latest);
  } else if (request.url === `/downloads/2.0.0/${archive}`) {
    const file = join(releases, "2.0.0", archive);
    response.writeHead(200, { "content-length": statSync(file).size });
    createReadStream(file).pipe(response);
  } else {
    send(404);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;

const state = join(directory, "state");
const suffix = createHash("sha256").update(state).digest("hex").slice(0, 12);
const label = `dev.hither.daemon-${suffix}`;
const plist = join(homedir(), `Library/LaunchAgents/${label}.plist`);
process.env.HITHER_STATE_DIR = state;
process.env.HITHER_URL = origin;
try {
  for (const version of ["1.0.0", "2.0.0"]) {
    execFileSync(
      process.execPath,
      [
        "scripts/package-mac.mjs",
        version,
        origin,
        process.arch,
        "--out",
        join(releases, version),
      ],
      {
        env: {
          ...process.env,
          HITHER_RELEASE_PUBLIC_KEY: publicKey
            .export({ format: "der", type: "spki" })
            .subarray(-32)
            .toString("base64"),
        },
        stdio: "inherit",
      }
    );
  }
  await mkdir(state);
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({
      url: origin,
      deviceId: "fixture",
      name: "Fixture",
      token: "fixture-only",
    })
  );
  execFileSync(
    join(releases, "1.0.0/Hither.app/Contents/MacOS/Hither"),
    ["service", "install"],
    { stdio: "inherit", timeout: 90_000 }
  );
  const module = join(directory, "control.mjs");
  await bundleTest(
    {
      ...virtualEntry(
        'export { contactHelper } from "./src/helper/local-control.ts";'
      ),
      platform: "node",
    },
    { format: "es", file: module, codeSplitting: false }
  );
  const { contactHelper } = await import(module);
  const running = async (version) => {
    for (let i = 0; i < 300; i++) {
      const status = await contactHelper("status", {}).catch(() => null);
      if (status?.appVersion === version) {
        return;
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(
      `Hither ${version} never answered: ${await readFile(join(state, "update-result.json"), "utf-8").catch(() => "no update result")}`
    );
  };
  await running("1.0.0");
  // The manifest names a disk image too; an update never downloads it.
  const published = join(directory, "published");
  await mkdir(published);
  await copyFile(join(releases, "2.0.0", archive), join(published, archive));
  await writeFile(join(published, archive.replace(".zip", ".dmg")), "unused");
  ({ latest } = await signedLatest(
    published,
    privateKey.export({ format: "pem", type: "pkcs8" })
  ));
  assert.equal(await contactHelper("update.check", {}), "ready");
  try {
    await contactHelper("update.restart", {});
  } catch (error) {
    // Launchd can stop the old helper before it sends its control reply.
    // Confirm the new version and its update result without retrying restart.
    if (
      !(error instanceof SyntaxError) ||
      error.message !== "Unexpected end of JSON input"
    ) {
      throw error;
    }
  }
  await running("2.0.0");
  for (let i = 0; i < 100; i++) {
    const result = await readFile(
      join(state, "update-result.json"),
      "utf-8"
    ).catch(() => "");
    if (result.includes('"ok"')) {
      break;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  assert.deepEqual(
    JSON.parse(await readFile(join(state, "update-result.json"), "utf-8")),
    { version: "2.0.0", ok: true }
  );
  console.log(
    "PASS: a signed Mac app checks, verifies, stages and restarts into a newer signed release"
  );
} catch (error) {
  console.error(
    await readFile(join(state, "daemon-error.log"), "utf-8").catch(() => "")
  );
  throw error;
} finally {
  for (const job of [label, `dev.hither.updater-${suffix}`]) {
    try {
      execFileSync(
        "/bin/launchctl",
        ["bootout", `gui/${process.getuid()}/${job}`],
        { stdio: "ignore" }
      );
    } catch {}
  }
  await rm(plist, { force: true });
  server.closeAllConnections();
  server.close();
  await rm(directory, { recursive: true, force: true });
}
