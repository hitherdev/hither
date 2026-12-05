import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

if (process.env.HITHER_PRODUCTION_TEST !== "yes") {
  throw new Error(
    "Explicitly set HITHER_PRODUCTION_TEST=yes to test the isolated deployment."
  );
}
const deploymentConfigPath =
  process.env.HITHER_DEPLOYMENT_CONFIG ??
  join(homedir(), ".config/hither/deployment.json");
const settings = JSON.parse(await readFile(deploymentConfigPath, "utf-8"));
const directory = await mkdtemp(join(tmpdir(), "hither-private-tunnel-"));
const chunk = Buffer.alloc(64 * 1024, 0x6d);
const bytes = 40 * 1024 ** 2;
async function* synthetic(size) {
  for (let left = size; left > 0; left -= chunk.length) {
    yield chunk.subarray(0, Math.min(left, chunk.length));
  }
}
async function digest(stream) {
  const hash = createHash("sha256");
  let count = 0;
  for await (const data of stream) {
    hash.update(data);
    count += data.length;
  }
  return { bytes: count, sha256: hash.digest("hex") };
}
const expected = await digest(synthetic(bytes));
const secretHash = createHash("sha256")
  .update(settings.TUNNEL_PROBE_SECRET)
  .digest();
const server = createServer((request, response) => {
  void serve(request, response).catch(() => response.destroy());
});
async function serve(request, response) {
  const provided = createHash("sha256")
    .update(request.headers["x-probe-key"] ?? "")
    .digest();
  if (!timingSafeEqual(secretHash, provided)) {
    response.writeHead(401).end();
    return;
  }
  const url = new URL(request.url, "http://localhost");
  const size = Number(url.searchParams.get("size"));
  if (
    url.pathname !== "/probe" ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 64 * 1024 ** 2
  ) {
    response.writeHead(400).end();
    return;
  }
  if (request.method === "GET") {
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": size,
    });
    await pipeline(Readable.from(synthetic(size)), response);
  } else if (request.method === "POST") {
    const result = await digest(request);
    response.writeHead(result.bytes === size ? 200 : 400, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify(result));
  } else {
    response.writeHead(405).end();
  }
}
let connector;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(18_844, "127.0.0.1", resolve);
  });
  await writeFile(join(directory, "token"), settings.tunnelToken, {
    mode: 0o600,
  });
  await writeFile(
    join(directory, "config.yaml"),
    "ingress:\n  - service: http_status:404\n",
    { mode: 0o600 }
  );
  const started = performance.now();
  connector = spawn(
    "/usr/local/bin/cloudflared",
    [
      "--config",
      join(directory, "config.yaml"),
      "--no-autoupdate",
      "tunnel",
      "--protocol",
      "quic",
      "run",
      "--token-file",
      join(directory, "token"),
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  let diagnostic = "";
  connector.stderr.on("data", (data) => {
    diagnostic = (diagnostic + data).slice(-4000);
  });
  const url = "https://hither.dev/api/admin/tunnel-probe";
  assert.equal((await fetch(`${url}?size=4`)).status, 401);
  const headers = { "X-Admin-Token": settings.ADMIN_TOKEN };
  const deadline = performance.now() + 60_000;
  for (;;) {
    const response = await fetch(`${url}?size=4`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    const reply = await response.text();
    if (response.ok && reply === "mmmm") {
      break;
    }
    if (performance.now() > deadline || connector.exitCode !== null) {
      const safeLog = diagnostic.replaceAll(settings.tunnelToken, "[redacted]");
      throw new Error(
        `Private tunnel did not become ready; HTTP ${response.status}: ${reply}; connector exit ${connector.exitCode}. ${safeLog}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const connectorReadyMs = performance.now() - started;
  const getStarted = performance.now();
  const response = await fetch(`${url}?size=${bytes}`, { headers });
  assert.equal(response.status, 200);
  const responseHeadersMs = performance.now() - getStarted;
  assert.deepEqual(await digest(response.body), expected);
  const downloadMs = performance.now() - getStarted;
  const postStarted = performance.now();
  const uploaded = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Length": String(bytes) },
    body: Readable.from(synthetic(bytes)),
    duplex: "half",
  });
  assert.equal(uploaded.status, 200);
  assert.deepEqual(await uploaded.json(), expected);
  const uploadMs = performance.now() - postStarted;
  console.log(
    JSON.stringify({
      bytes,
      connectorReadyMs,
      responseHeadersMs,
      downloadMs,
      uploadMs,
    })
  );
  console.log(
    "PASS: branded Worker to private managed tunnel; 40 MiB streaming both directions, SHA-256 equality, and unauthorized rejection"
  );
} finally {
  if (connector && connector.exitCode === null) {
    connector.kill();
    await once(connector, "exit");
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
