import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vite-plus/test";

import { Hither } from "../../dist/sdk/index.js";
import {
  checkUploadDestination,
  startBulkJob,
  transferFailure,
} from "../../src/helper/transfers.ts";
import { partCount } from "../../src/server/bulk/transfers.ts";
import {
  pairingFixture,
  credentialFixture,
} from "../support/credential-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const mib = 1024 ** 2;
const gib = 1024 ** 3;

/** An R2 bucket with the multipart, range and listing calls transfers use. */
function multipartBucket() {
  const objects = new Map();
  const uploads = new Map();
  const missing = () =>
    new Error("The specified multipart upload does not exist. (10024)");
  const bucket = {
    objects,
    uploads,
    reads: 0,
    createMultipartUpload: async (key, { customMetadata } = {}) => {
      const uploadId = randomUUID();
      uploads.set(uploadId, { key, parts: new Map(), customMetadata });
      return { uploadId, abort: async () => uploads.delete(uploadId) };
    },
    resumeMultipartUpload: (key, uploadId) => ({
      // Parts arrive as a stream, like the Worker sends them.
      uploadPart: async (partNumber, body) => {
        const bytes = Buffer.from(await new Response(body).arrayBuffer());
        const etag = sha256(bytes).slice(0, 32);
        uploads.get(uploadId).parts.set(partNumber, { bytes, etag });
        return { partNumber, etag };
      },
      complete: async (parts) => {
        const upload = uploads.get(uploadId);
        const chunks = parts.map(({ partNumber, etag }) => {
          const part = upload.parts.get(partNumber);
          assert.equal(part.etag, etag, "completion names each part's etag");
          return part.bytes;
        });
        objects.set(key, {
          bytes: Buffer.concat(chunks),
          customMetadata: upload.customMetadata,
        });
        uploads.delete(uploadId);
      },
      abort: async () => {
        if (!uploads.delete(uploadId)) {
          throw missing();
        }
      },
    }),
    head: async (key) =>
      objects.has(key)
        ? {
            size: objects.get(key).bytes.length,
            customMetadata: objects.get(key).customMetadata,
          }
        : null,
    get: async (key, options) => {
      bucket.reads++;
      const object = objects.get(key);
      if (!object) {
        return null;
      }
      const { offset = 0, length = object.bytes.length } = options?.range ?? {};
      return {
        size: object.bytes.length,
        body: new Response(object.bytes.subarray(offset, offset + length)).body,
        httpEtag: '"fixture"',
        customMetadata: object.customMetadata,
      };
    },
    delete: async (keys) => {
      for (const key of [keys].flat()) {
        objects.delete(key);
      }
    },
    list: async ({ prefix }) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
  };
  return bucket;
}

test("the largest transfer fits R2's part limit", () => {
  assert.equal(partCount(10 * gib), 1280);
  assert.equal(partCount(0), 1, "an empty file is one empty part");
});

test("bulk", async () => {
  const { db, env, fetch, helperProtocolVersion, DeviceConnection } =
    await workerFixture();
  const origin = "https://fixture.test";
  const bucket = multipartBucket();
  env.BULK = bucket;
  // A real broker per computer. Its helper socket follows `online`, and
  // background work is collected so each step can finish it.
  let online = true;
  let protocol = helperProtocolVersion;
  const background = [];
  const socket = {
    deserializeAttachment: () => ({ protocol }),
    serializeAttachment: () => {},
    send: () => {},
    close: () => {},
  };
  // How the fake helper answers a transfer: run it, accept without running,
  // hold it until released, or report an unknown outcome.
  let helper = "run";
  let helperCheck = async () => {};
  const dispatched = [];
  const held = [];
  const helperDone = [];
  const dispatchWaiters = [];
  const untilDispatched = async (count) =>
    await new Promise((resolve) => {
      const check = () =>
        dispatched.length >= count ? resolve() : dispatchWaiters.push(check);
      check();
    });
  const awake = { held: 0, released: 0 };
  const runOnHelper = async (call) => {
    const done = Promise.withResolvers();
    helperDone.push(done.promise);
    await startBulkJob(
      call.operation === "bulk.export" ? "export" : "upload",
      call.args,
      origin,
      {
        check: async () => await helperCheck(),
        finished: async (ok, error) => done.resolve({ ok, error }),
        retryMs: 0,
        keepAwake: () => {
          awake.held++;
          return () => awake.released++;
        },
      }
    );
  };
  const reply = (call, error) =>
    error
      ? { id: call.id, ok: false, error }
      : { id: call.id, ok: true, result: { status: "accepted" } };
  async function fakeHelper(call) {
    if (!online) {
      return reply(call, "device_offline");
    }
    if (call.args.transferId === undefined) {
      // The upload preflight runs the helper's real destination check.
      try {
        await checkUploadDestination(call.args.path, call.args.size);
        return reply(call);
      } catch (error) {
        return reply(call, error.message);
      }
    }
    dispatched.push(call);
    for (const waiter of dispatchWaiters.splice(0)) {
      waiter();
    }
    if (helper === "already_running") {
      return reply(call, "bulk_already_running");
    }
    if (helper === "unknown") {
      return reply(call, "outcome_unknown");
    }
    if (helper === "hold") {
      held.push(async () => await runOnHelper(call));
      return reply(call);
    }
    if (helper === "run") {
      try {
        await runOnHelper(call);
      } catch (error) {
        return reply(call, error.message);
      }
    }
    return reply(call);
  }
  const brokers = new Map();
  const created = new Map();
  const brokerFor = (id) => {
    if (!brokers.has(id)) {
      const broker = new DeviceConnection(
        {
          getWebSockets: () => (online ? [socket] : []),
          waitUntil: (promise) => background.push(promise),
        },
        env
      );
      broker.executeOperation = async (call) =>
        JSON.stringify(await fakeHelper(call));
      const create = broker.createTransfer.bind(broker);
      broker.createTransfer = async (transfer, maxBytes) => {
        const result = await create(transfer, maxBytes);
        created.get(transfer.id)?.();
        return result;
      };
      brokers.set(id, broker);
    }
    return brokers.get(id);
  };
  env.DEVICES = { getByName: brokerFor };
  const untilCreated = async (id) =>
    await new Promise((resolve) => created.set(id, resolve));
  async function settle() {
    while (background.length) {
      await background.shift();
    }
  }
  const post = async (path, token, data) => {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(data),
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const action = async (endpoint, name, init) => {
    const url = new URL(endpoint);
    url.searchParams.set("action", name);
    return await fetch(url, init);
  };
  const app = { id: randomUUID() };
  const pairing = pairingFixture(db, app.id, "alice");
  const deviceToken = "a".repeat(64);
  const claimed = await post("/api/devices/register", null, {
    code: pairing.code,
    name: "bulk",
    deviceToken,
  });
  const { deviceId } = claimed;
  db.prepare("UPDATE devices SET protocol=?").run(helperProtocolVersion);
  const fixtures = credentialFixture(db, fetch, origin, app.id);
  const credential = fixtures.agent("alice");
  const remote = await new Hither({
    url: origin,
    token: credential.token,
    fetch,
  }).device(deviceId);
  const broker = brokerFor(deviceId);
  protocol = 13;
  await assert.rejects(
    async () => remote.exportFile("/test"),
    (error) => error.code === "helper_upgrade_required"
  );
  // Exercise the real broker version gate, since this fixture replaces executeOperation.
  const execute = broker.executeOperation;
  broker.executeOperation =
    DeviceConnection.prototype.executeOperation.bind(broker);
  await assert.rejects(
    async () => remote.prepareBulkUpload(10, "/test"),
    (error) => error.code === "helper_upgrade_required"
  );
  broker.executeOperation = execute;
  protocol = helperProtocolVersion;
  const rows = (query, ...binds) =>
    broker.ctx.storage.sql.exec(query, ...binds).toArray();
  const transferRow = (id) =>
    rows("SELECT * FROM transfers WHERE id = ?", id)[0];
  const expireNow = (id) =>
    rows(
      "UPDATE transfers SET expires_at = ? WHERE id = ?",
      Date.now() - 1,
      id
    );
  const cancelUnfinished = async () => {
    for (const { id } of rows(
      "SELECT id FROM transfers WHERE status NOT IN ('completed','cancelled','failed','expired')"
    )) {
      await remote.cancelBulk(id);
    }
    await settle();
  };
  const putPart = async (upload, bytes, number = 1) =>
    await fetch(`${upload.uploadUrl}&partNumber=${number}`, {
      method: "PUT",
      body: bytes,
      headers: { "Content-Length": String(bytes.length) },
    });
  const complete = async (upload) => {
    const response = await fetch(upload.completeUrl, { method: "POST" });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json();
  };
  const directory = await mkdtemp(join(tmpdir(), "hither-bulk-"));
  const helperFetch = globalThis.fetch;
  // The helper's transfer code talks to this Worker.
  globalThis.fetch = fetch;
  try {
    // An export is staged by the helper and answered when ready, without polling.
    const source = join(directory, "dump.zip");
    await writeFile(source, "abc");
    const requestId = randomUUID();
    const ready = await remote.exportFile(source, "/workspace/dump.zip", {
      requestId,
    });
    assert.equal(ready.status, "ready");
    assert.equal(
      ready.transferId,
      `${deviceId}.${requestId}`,
      "a transfer's ID is its call ID"
    );
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.ok(bucket.objects.has(`bulk/${deviceId}/${requestId}`));
    // A status check, including the new download link and its history entry,
    // needs only authentication, the current connection and one broker trip.
    const prepare = vi.spyOn(env.DB, "prepare");
    const getBroker = vi.spyOn(env.DEVICES, "getByName");
    const refreshed = await remote.bulkStatus(ready.transferId);
    const counts = [prepare.mock.calls.length, getBroker.mock.calls.length];
    prepare.mockRestore();
    getBroker.mockRestore();
    assert.deepEqual(counts, [2, 1]);
    assert.notEqual(refreshed.downloadUrl, ready.downloadUrl);
    assert.equal(await (await fetch(refreshed.downloadUrl)).text(), "abc");
    assert.equal(
      rows("SELECT status FROM calls WHERE operation='bulk.status'")[0].status,
      "completed"
    );
    const download = await fetch(ready.downloadUrl);
    assert.equal(await download.text(), "abc");
    assert.equal(download.headers.get("Content-Type"), "application/zip");
    const range = async (value) =>
      await fetch(ready.downloadUrl, { headers: { Range: value } });
    const middle = await range("bytes=1-1");
    assert.equal(middle.status, 206);
    assert.equal(middle.headers.get("Content-Range"), "bytes 1-1/3");
    assert.equal(await middle.text(), "b");
    assert.equal(await (await range("bytes=-2")).text(), "bc");
    assert.equal(await (await range("bytes=1-")).text(), "bc");
    for (const invalid of ["bytes=3-", "bytes=2-1", "bytes=-0", "items=0-1"]) {
      assert.equal((await range(invalid)).status, 416, invalid);
    }
    const exportEndpoint = dispatched.at(-1).args.endpoint;
    assert.equal(
      (await action(exportEndpoint, "download")).status,
      401,
      "the helper's capability cannot download an export"
    );
    await assert.rejects(
      async () => remote.exportFile(source, undefined, { requestId }),
      (error) => error.code === "duplicate_request_id"
    );

    // Another computer's agent can't route to it; another agent can't see it.
    const secondApp = { id: randomUUID() };
    const secondPairing = pairingFixture(db, secondApp.id, "bob");
    const secondDevice = await post("/api/devices/register", null, {
      code: secondPairing.code,
      name: "other",
      deviceToken: "b".repeat(64),
    });
    db.prepare("UPDATE devices SET protocol=?").run(helperProtocolVersion);
    const other = await credentialFixture(db, fetch, origin, secondApp.id)
      .client("bob")
      .device(secondDevice.deviceId);
    await assert.rejects(
      async () => other.bulkStatus(ready.transferId),
      (error) => error.code === "transfer_device_mismatch"
    );
    const bobId = fixtures.agent("bob").agentId;
    db.prepare(
      'INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions,approved_permissions) VALUES(?,?,?,\'active\',0,0,\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\',\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\',\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\')'
    ).run(randomUUID(), bobId, deviceId);
    const bob = await fixtures.client("bob").device(deviceId);
    await assert.rejects(
      async () => bob.bulkStatus(ready.transferId),
      (error) => error.code === "transfer_not_found"
    );

    // An existing link follows the connection, checked before R2 is read.
    const readsBefore = bucket.reads;
    const ownConnection = (sql, ...binds) =>
      db
        .prepare(
          `UPDATE connections SET ${sql} WHERE device_id=? AND agent_id=?`
        )
        .run(...binds, deviceId, credential.agentId);
    ownConnection("status='ended',ended_reason='revoked',ended_at=1");
    assert.equal((await fetch(ready.downloadUrl)).status, 403);
    ownConnection("status='active',ended_reason=NULL,ended_at=NULL");
    ownConnection("access_expires_at=?", Date.now() - 1);
    assert.equal((await fetch(ready.downloadUrl)).status, 403);
    ownConnection("access_expires_at=?", Date.now() + 86_400_000);
    db.prepare("UPDATE devices SET removed_at = 1 WHERE id = ?").run(deviceId);
    assert.equal((await fetch(ready.downloadUrl)).status, 403);
    db.prepare("UPDATE devices SET removed_at = NULL WHERE id = ?").run(
      deviceId
    );
    assert.equal(bucket.reads, readsBefore, "denied requests never read R2");
    rows(
      "UPDATE transfer_links SET expires_at = ? WHERE transfer_id = ?",
      Date.now() - 1,
      ready.transferId
    );
    assert.equal((await fetch(ready.downloadUrl)).status, 401);

    // An uncertain send is never repeated; the stall deadline fails it.
    helper = "unknown";
    const unknownId = randomUUID();
    const unknownSent = untilDispatched(dispatched.length + 1);
    const unknownStart = remote.exportFile(source, undefined, {
      requestId: unknownId,
    });
    await unknownSent;
    await settle();
    const unknownTransfer = `${deviceId}.${unknownId}`;
    assert.equal(transferRow(unknownTransfer).status, "pending");
    const sendsBefore = dispatched.length;
    await broker.startTransfers();
    assert.equal(dispatched.length, sendsBefore, "nothing is sent twice");
    expireNow(unknownTransfer);
    await broker.alarm();
    await settle();
    const stalledExport = await unknownStart;
    assert.equal(stalledExport.status, "failed");
    assert.equal(stalledExport.error, "transfer_stalled");

    // Four transfers run on the computer at once. Later ones queue in order
    // and start as slots free; a ready export holds no slot.
    helper = "hold";
    const firstSent = dispatched.length;
    const busy = Array.from({ length: 4 }, async () =>
      remote.exportFile(source)
    );
    await untilDispatched(firstSent + 4);
    const [fifth, sixth] = [randomUUID(), randomUUID()];
    const fifthCreated = untilCreated(`${deviceId}.${fifth}`);
    const fifthDone = remote.exportFile(source, undefined, {
      requestId: fifth,
    });
    await fifthCreated;
    const sixthCreated = untilCreated(`${deviceId}.${sixth}`);
    const sixthDone = remote.exportFile(source, undefined, {
      requestId: sixth,
    });
    await sixthCreated;
    await settle();
    assert.equal(dispatched.length, firstSent + 4, "the fifth waits");
    const fifthQueued = await remote.bulkStatus(`${deviceId}.${fifth}`);
    assert.equal(fifthQueued.status, "queued");
    assert.equal(fifthQueued.queuePosition, 1);
    assert.equal(fifthQueued.waitingFor, "transfer_slot");
    assert.equal(
      (await remote.bulkStatus(`${deviceId}.${sixth}`)).queuePosition,
      2
    );
    helper = "run";
    for (const run of held.splice(0)) {
      await run();
    }
    const finished = await Promise.all([...busy, fifthDone, sixthDone]);
    assert.deepEqual(
      finished.map((result) => result.status),
      Array.from({ length: 6 }, () => "ready"),
      "queued exports still answer ready within the wait"
    );
    const order = dispatched.map((call) => call.args.transferId);
    assert.ok(
      order.indexOf(`${deviceId}.${fifth}`) <
        order.indexOf(`${deviceId}.${sixth}`),
      "the queue is first in, first out"
    );
    await settle();
    await cancelUnfinished();

    // An offline computer queues an export at once instead of waiting.
    online = false;
    const offlineExport = await remote.exportFile(source);
    assert.equal(offlineExport.status, "queued");
    assert.equal(offlineExport.waitingFor, "computer_offline");
    assert.equal(offlineExport.queuePosition, 1);
    await remote.cancelBulk(offlineExport.transferId);

    // Sixteen unfinished transfers per computer; anonymous agents get 1 GiB.
    const staged = [];
    for (let i = 0; i < 16; i++) {
      const upload = await remote.prepareBulkUpload(
        1,
        join(directory, `${i}.bin`)
      );
      assert.equal(upload.pathChecked, false, "offline skips the preflight");
      staged.push(upload);
    }
    await assert.rejects(
      async () => remote.prepareBulkUpload(1, join(directory, "17.bin")),
      (error) => error.code === "transfer_staging_full"
    );
    await cancelUnfinished();
    await assert.rejects(
      async () => remote.prepareBulkUpload(gib + 1, join(directory, "big")),
      (error) => error.code === "invalid_transfer_size"
    );
    await remote.prepareBulkUpload(600 * mib, join(directory, "a.bin"));
    await assert.rejects(
      async () => remote.prepareBulkUpload(600 * mib, join(directory, "b")),
      (error) => error.code === "transfer_staging_full"
    );
    await cancelUnfinished();
    const owner = randomUUID();
    db.prepare(
      "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,'Owner','owner@example.test',0,0)"
    ).run(owner);
    const agentKind = (kind) =>
      db
        .prepare("UPDATE agents SET kind=?, account_id=? WHERE id=?")
        .run(kind, kind === "account" ? owner : null, credential.agentId);
    agentKind("account");
    const huge = await remote.prepareBulkUpload(
      10 * gib,
      join(directory, "huge")
    );
    assert.equal(huge.partSize, 8 * mib);
    await assert.rejects(
      async () => remote.prepareBulkUpload(1, join(directory, "more")),
      (error) => error.code === "transfer_staging_full",
      "an account's 10 GiB is per computer too"
    );
    await assert.rejects(
      async () => remote.prepareBulkUpload(10 * gib + 1, "/test"),
      (error) => error.code === "invalid_transfer_size"
    );
    await cancelUnfinished();
    agentKind("anonymous_oauth");

    // An export checks the agent's limit and the computer's staging when it starts.
    online = true;
    const big = join(directory, "big.bin");
    await writeFile(big, "");
    await truncate(big, gib + 1);
    const tooBig = await remote.exportFile(big);
    assert.equal(tooBig.status, "failed");
    assert.equal(tooBig.error, "invalid_transfer_size");
    online = false;
    await remote.prepareBulkUpload(gib - 2, join(directory, "fills.bin"));
    online = true;
    const noRoom = await remote.exportFile(source);
    assert.equal(noRoom.status, "failed");
    assert.equal(noRoom.error, "transfer_staging_full");
    await cancelUnfinished();

    // An online helper checks the destination before anything is uploaded.
    await assert.rejects(
      async () => remote.prepareBulkUpload(3, directory),
      (error) => error.code === "destination_is_directory"
    );
    if (process.getuid?.() !== 0) {
      const locked = join(directory, "locked");
      await mkdir(locked);
      await chmod(locked, 0o500);
      await assert.rejects(
        async () => remote.prepareBulkUpload(3, join(locked, "new", "x.bin")),
        (error) => error.code === "file_access_denied"
      );
      await chmod(locked, 0o700);
    }

    // Concurrent PUTs of one part both record; the later ETag wins, and a
    // part that lands after the transfer stopped uploading isn't recorded.
    const concurrent = await remote.prepareBulkUpload(
      3,
      join(directory, "concurrent.bin")
    );
    const part = {
      transfer_id: concurrent.transferId,
      part_number: 1,
      bytes: 3,
      etag: "first",
    };
    assert.equal(broker.recordTransferPart(part), "ok");
    assert.equal(broker.recordTransferPart({ ...part, etag: "second" }), "ok");
    assert.equal(
      rows(
        "SELECT etag FROM transfer_parts WHERE transfer_id = ?",
        concurrent.transferId
      )[0].etag,
      "second"
    );
    await remote.cancelBulk(concurrent.transferId);
    assert.equal(
      broker.recordTransferPart({ ...part, etag: "late" }),
      "transfer_unavailable"
    );

    // One upload call stages the file and delivers it to its path.
    const target = join(directory, "received.bin");
    const upload = await remote.prepareBulkUpload(10, target);
    assert.equal(upload.status, "uploading");
    assert.equal(upload.pathChecked, true);
    assert.equal(upload.partSize, 8 * mib);
    const partBytes = new Uint8Array(10).fill(7);
    const tooLong = await putPart(upload, new Uint8Array(11).fill(7));
    assert.equal(tooLong.status, 400, "a part must be its exact length");
    assert.equal((await tooLong.json()).error, "invalid_part_size");
    // A body that ends before its Content-Length was cut short in transit.
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const cut = fetch(`${upload.uploadUrl}&partNumber=1`, {
      method: "PUT",
      body: readable,
      duplex: "half",
      headers: { "Content-Length": "10" },
    });
    await writer.write(new Uint8Array(4).fill(7));
    await writer.close();
    const short = await cut;
    assert.equal(short.status, 400);
    assert.equal((await short.json()).error, "invalid_part_size");
    assert.equal(
      (await remote.bulkStatus(upload.transferId)).uploadedBytes,
      0,
      "a part of the wrong length is never recorded"
    );
    assert.equal(
      (await fetch(upload.completeUrl, { method: "POST" })).status,
      409
    );
    // A repeated part replaces the earlier one, and completion joins the last.
    assert.equal(
      (await putPart(upload, new Uint8Array(10).fill(1))).status,
      200
    );
    const firstEtag = rows(
      "SELECT etag FROM transfer_parts WHERE transfer_id = ?",
      upload.transferId
    )[0].etag;
    assert.equal((await putPart(upload, partBytes)).status, 200);
    assert.notEqual(
      rows(
        "SELECT etag FROM transfer_parts WHERE transfer_id = ?",
        upload.transferId
      )[0].etag,
      firstEtag
    );
    assert.equal(
      (await action(upload.uploadUrl, "download")).status,
      409,
      "an upload link can't download what it uploaded"
    );
    const delivering = await complete(upload);
    assert.equal(delivering.status, "delivering");
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.deepEqual(await readFile(target), Buffer.from(partBytes));
    assert.equal(transferRow(upload.transferId).status, "completed");
    assert.equal(
      bucket.objects.has(`bulk/${deviceId}/${upload.transferId.slice(37)}`),
      false
    );
    assert.equal(
      (await action(upload.uploadUrl, "check", { method: "POST" })).status,
      401,
      "the upload link stops working once the upload is complete"
    );
    // A final status survives a late cancel or helper failure report.
    const deliveryEndpoint = dispatched.at(-1).args.endpoint;
    assert.equal(
      (await remote.cancelBulk(upload.transferId)).status,
      "completed"
    );
    assert.equal(
      (await action(deliveryEndpoint, "fail", { method: "POST" })).status,
      200
    );
    assert.equal(transferRow(upload.transferId).status, "completed");

    // An upload to an offline computer is delivered once it is back.
    online = false;
    const laterTarget = join(directory, "later.bin");
    const later = await remote.prepareBulkUpload(5, laterTarget);
    const laterBytes = new Uint8Array([1, 2, 3, 4, 5]);
    assert.equal((await putPart(later, laterBytes)).status, 200);
    const waiting = await complete(later);
    assert.equal(waiting.status, "queued");
    assert.equal(waiting.waitingFor, "computer_offline");
    assert.equal(waiting.queuePosition, 1);
    assert.equal(transferRow(later.transferId).capability_hash, null);
    assert.equal(
      (await action(later.uploadUrl, "download")).status,
      401,
      "a queued upload's staged bytes can't be downloaded with its upload link"
    );
    online = true;
    // Reconnecting starts the queue; the alarm does the same.
    await broker.alarm();
    await settle();
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.deepEqual(await readFile(laterTarget), Buffer.from(laterBytes));
    assert.equal(
      (await remote.bulkStatus(later.transferId)).status,
      "completed"
    );

    // A delivery the helper stops reporting on goes back to the queue with a new key.
    helper = "accept";
    const stallTarget = join(directory, `${"a".repeat(196)}.bin`);
    const stalling = await remote.prepareBulkUpload(5, stallTarget);
    assert.equal((await putPart(stalling, laterBytes)).status, 200);
    assert.equal((await complete(stalling)).status, "delivering");
    const staleEndpoint = dispatched.at(-1).args.endpoint;
    expireNow(stalling.transferId);
    assert.equal(
      (await remote.bulkStatus(stalling.transferId)).status,
      "delivering"
    );
    helper = "already_running";
    await broker.alarm();
    await settle();
    assert.equal(transferRow(stalling.transferId).status, "queued");
    helper = "run";
    await broker.alarm();
    await settle();
    assert.notEqual(dispatched.at(-1).args.endpoint, staleEndpoint);
    assert.equal(
      (await action(staleEndpoint, "download")).status,
      401,
      "the stalled delivery's key stops working"
    );
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.deepEqual(
      await readFile(stallTarget),
      Buffer.from(laterBytes),
      "a 200-byte filename writes atomically via a short temp name"
    );

    // A delivery whose download drops resumes from the bytes it has.
    const downloadFaults = [];
    const downloadRanges = [];
    globalThis.fetch = async (input, init) => {
      if (new URL(input).searchParams.get("action") === "download") {
        downloadRanges.push(init?.headers?.Range ?? null);
        const fault = downloadFaults.shift();
        if (fault) {
          return await fault(input, init);
        }
      }
      return await fetch(input, init);
    };
    const dropAfter = (count) => async (input, init) => {
      const full = await fetch(input, init);
      const head = new Uint8Array(await full.arrayBuffer()).subarray(0, count);
      let sent = false;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (sent) {
              controller.error(new TypeError("terminated"));
              return;
            }
            sent = true;
            controller.enqueue(head);
          },
        }),
        { status: full.status, headers: full.headers }
      );
    };
    const resumeTarget = join(directory, "resumed.bin");
    const resumeBytes = Buffer.from(
      Array.from({ length: 64 * 1024 }, (_, index) => (index * 31) % 251)
    );
    const resuming = await remote.prepareBulkUpload(
      resumeBytes.length,
      resumeTarget
    );
    assert.equal((await putPart(resuming, resumeBytes)).status, 200);
    downloadFaults.push(
      dropAfter(1000),
      async () => new Response("unavailable", { status: 503 })
    );
    downloadRanges.length = 0;
    assert.equal((await complete(resuming)).status, "delivering");
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.deepEqual(
      downloadRanges,
      [null, "bytes=1000-", "bytes=1000-"],
      "a dropped stream and a server error both resume at the byte reached"
    );
    assert.deepEqual(await readFile(resumeTarget), resumeBytes);
    assert.equal(transferRow(resuming.transferId).status, "completed");

    // A refused download never retries or requeues.
    const refusedTarget = join(directory, "refused.bin");
    const refused = await remote.prepareBulkUpload(5, refusedTarget);
    assert.equal((await putPart(refused, laterBytes)).status, 200);
    downloadFaults.push(async () =>
      Response.json({ error: "transfer_not_ready" }, { status: 409 })
    );
    downloadRanges.length = 0;
    await complete(refused);
    assert.deepEqual(await helperDone.at(-1), {
      ok: false,
      error: "transfer_not_active",
    });
    assert.equal(downloadRanges.length, 1);
    assert.equal(transferRow(refused.transferId).status, "failed");
    assert.equal(
      bucket.objects.has(`bulk/${deviceId}/${refused.transferId.slice(37)}`),
      false
    );
    globalThis.fetch = fetch;

    // An export repeats a part or completion whose reply was lost, and
    // stops its other workers once one gives up.
    const exportFaults = new Map();
    const exportCalls = [];
    globalThis.fetch = async (input, init) => {
      const params = new URL(input).searchParams;
      const name = params.get("action");
      const call = name === "part" ? `part${params.get("partNumber")}` : name;
      exportCalls.push(call);
      const fault = exportFaults.get(call)?.shift();
      return fault ? await fault(input, init) : await fetch(input, init);
    };
    const lostReply = async (input, init) => {
      await fetch(input, init);
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("other side closed"), {
          code: "UND_ERR_SOCKET",
        }),
      });
    };
    const proxyPage = async () =>
      new Response("<html>Bad gateway</html>", { status: 502 });
    const faultyExport = async (faults, bytes = "abc") => {
      const path = join(directory, "faulty.bin");
      await writeFile(path, typeof bytes === "number" ? "" : bytes);
      if (typeof bytes === "number") {
        await truncate(path, bytes);
      }
      exportFaults.clear();
      for (const [call, list] of Object.entries(faults)) {
        exportFaults.set(call, list);
      }
      exportCalls.length = 0;
      const started = await remote.exportFile(path);
      return { started, local: await helperDone.at(-1) };
    };
    const retried = await faultyExport({
      part1: [lostReply, proxyPage],
      complete: [lostReply],
    });
    assert.equal(retried.started.status, "ready");
    assert.deepEqual(retried.local, { ok: true, error: undefined });
    assert.deepEqual(
      exportCalls.filter((call) => call !== "check"),
      ["initialize", "part1", "part1", "part1", "complete", "complete"],
      "a recorded part and a finished export both answer a repeat"
    );
    assert.equal(
      await (await fetch(retried.started.downloadUrl)).text(),
      "abc"
    );

    for (const [status, error, failure] of [
      [401, "unauthorized", "bulk_transfer_failed"],
      [403, "folder_access_denied", "folder_access_denied"],
      [409, "transfer_not_uploading", "transfer_not_uploading"],
    ]) {
      const refusedPart = await faultyExport({
        part1: [async () => Response.json({ error }, { status })],
      });
      assert.equal(refusedPart.started.status, "failed");
      assert.equal(
        refusedPart.local.error,
        failure,
        `${status} keeps its code`
      );
      assert.equal(
        exportCalls.filter((call) => call === "part1").length,
        1,
        `a ${status} refusal is never repeated`
      );
    }

    const exhausted = Promise.withResolvers();
    const drop = async () => {
      throw new TypeError("fetch failed");
    };
    // Parts 2..6 wait until part 1 has used its retries.
    const afterExhausted = async (input, init) => {
      await exhausted.promise;
      init.signal.throwIfAborted();
      return await fetch(input, init);
    };
    const eightParts = Buffer.alloc(7 * 8 * mib + 1);
    const stopped = await faultyExport(
      {
        part1: [
          drop,
          drop,
          drop,
          async () => {
            exhausted.resolve();
            throw new TypeError("fetch failed");
          },
        ],
        part2: [afterExhausted],
        part3: [afterExhausted],
        part4: [afterExhausted],
        part5: [afterExhausted],
        part6: [afterExhausted],
      },
      eightParts
    );
    assert.equal(stopped.started.status, "failed");
    assert.equal(stopped.local.error, "bulk_network_error");
    assert.deepEqual(
      exportCalls
        .filter((call) => call.startsWith("part"))
        .toSorted((a, b) => a.localeCompare(b)),
      [
        "part1",
        "part1",
        "part1",
        "part1",
        "part2",
        "part3",
        "part4",
        "part5",
        "part6",
      ],
      "the other workers stop instead of sending parts 7 and 8"
    );

    // A long export keeps the computer awake until it ends; a quick one doesn't.
    const awakeDuring = async (faults, bytes) => {
      awake.held = 0;
      awake.released = 0;
      const { started } = await faultyExport(faults, bytes);
      return { status: started.status, ...awake };
    };
    assert.deepEqual(await awakeDuring({}), {
      status: "ready",
      held: 0,
      released: 0,
    });
    const refuse = async () =>
      Response.json({ error: "transfer_not_uploading" }, { status: 409 });
    assert.deepEqual(
      await awakeDuring(
        {
          part1: [refuse],
          part2: [refuse],
          part3: [refuse],
          part4: [refuse],
          part5: [refuse],
          part6: [refuse],
        },
        256 * mib
      ),
      { status: "failed", held: 1, released: 1 },
      "a 256 MiB export holds from the start and releases on failure"
    );
    // Each part takes three minutes on a fake clock, so after any first part
    // at least as much again remains.
    const slowPart = async (input, init) => {
      vi.advanceTimersByTime(3 * 60_000);
      return await fetch(input, init);
    };
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      assert.deepEqual(
        await awakeDuring(
          { part1: [slowPart], part2: [slowPart], part3: [slowPart] },
          2 * 8 * mib + 1
        ),
        { status: "ready", held: 1, released: 1 },
        "a slow export holds once its pace predicts two more minutes"
      );
    } finally {
      vi.useRealTimers();
    }
    globalThis.fetch = fetch;

    // A delivery the helper gave up on over the network waits in the queue
    // with its staged bytes; a local refusal fails it and frees them.
    helper = "accept";
    const retryTarget = join(directory, "retried.bin");
    const retrying = await remote.prepareBulkUpload(5, retryTarget);
    const retryKey = `bulk/${deviceId}/${retrying.transferId.slice(37)}`;
    assert.equal((await putPart(retrying, laterBytes)).status, 200);
    assert.equal((await complete(retrying)).status, "delivering");
    const droppedEndpoint = dispatched.at(-1).args.endpoint;
    const dispatchedBefore = dispatched.length;
    const networkFailure = await action(droppedEndpoint, "fail", {
      method: "POST",
      body: JSON.stringify({ error: "bulk_network_error" }),
    });
    assert.deepEqual(await networkFailure.json(), { status: "queued" });
    await settle();
    assert.equal(transferRow(retrying.transferId).status, "queued");
    assert.equal(transferRow(retrying.transferId).capability_hash, null);
    assert.ok(bucket.objects.has(retryKey), "the staged bytes stay");
    assert.ok(
      broker.transferRetryAt > Date.now(),
      "the retry waits for the alarm"
    );
    assert.equal(
      dispatched.length,
      dispatchedBefore,
      "no immediate redelivery"
    );
    assert.equal(
      (await action(droppedEndpoint, "download")).status,
      401,
      "the failed delivery's key stops working"
    );
    helper = "run";
    await broker.alarm();
    await settle();
    assert.deepEqual(await helperDone.at(-1), { ok: true, error: undefined });
    assert.deepEqual(await readFile(retryTarget), Buffer.from(laterBytes));
    assert.equal(transferRow(retrying.transferId).status, "completed");

    helper = "accept";
    const fullDisk = await remote.prepareBulkUpload(
      5,
      join(directory, "full.bin")
    );
    const fullKey = `bulk/${deviceId}/${fullDisk.transferId.slice(37)}`;
    assert.equal((await putPart(fullDisk, laterBytes)).status, 200);
    assert.equal((await complete(fullDisk)).status, "delivering");
    const diskFailure = await action(dispatched.at(-1).args.endpoint, "fail", {
      method: "POST",
      body: JSON.stringify({ error: "disk_full" }),
    });
    assert.deepEqual(await diskFailure.json(), { status: "failed" });
    assert.equal(transferRow(fullDisk.transferId).status, "failed");
    assert.equal(transferRow(fullDisk.transferId).error, "disk_full");
    assert.equal(bucket.objects.has(fullKey), false);
    helper = "run";

    // Public /api/bulk requests with unknown devices reject before touching any DO:
    // file-level actions reject at D1, and signed part PUTs reject at HMAC verification.
    const unknownDevice = randomUUID();
    const brokerLookups = [];
    env.DEVICES = {
      getByName: (name) => {
        brokerLookups.push(name);
        return brokerFor(name);
      },
    };
    try {
      const unknownUrl = `${origin}/api/bulk?transferId=${unknownDevice}.${randomUUID()}&agent=${randomUUID()}&key=bad&action=download`;
      assert.equal((await fetch(unknownUrl)).status, 403);
      assert.deepEqual(
        brokerLookups,
        [],
        "unknown devices never instantiate a Durable Object"
      );
      const unknownPartUrl = `${origin}/api/bulk?transferId=${unknownDevice}.${randomUUID()}&agent=${randomUUID()}&key=bad&sig=${"0".repeat(64)}&action=part&partNumber=1`;
      assert.equal(
        (
          await fetch(unknownPartUrl, {
            method: "PUT",
            headers: { "Content-Length": "1" },
            body: new Uint8Array([1]),
          })
        ).status,
        401
      );
      assert.deepEqual(
        brokerLookups,
        [],
        "unsigned or forged part uploads never instantiate a Durable Object"
      );
      const missingAgent = `${origin}/api/bulk?transferId=${deviceId}.${randomUUID()}&key=bad&action=download`;
      assert.equal((await fetch(missingAgent)).status, 404);
      assert.deepEqual(brokerLookups, []);
    } finally {
      env.DEVICES = { getByName: brokerFor };
    }

    // Signed part PUTs skip D1 entirely, while complete still enforces D1 revocation.
    const d1SkipUpload = await remote.prepareBulkUpload(
      4,
      join(directory, "skip-d1.bin")
    );
    const tampered = new URL(`${d1SkipUpload.uploadUrl}&partNumber=1`);
    tampered.searchParams.set("sig", "a".repeat(64));
    assert.equal(
      (
        await fetch(tampered, {
          method: "PUT",
          headers: { "Content-Length": "4" },
          body: new Uint8Array(4),
        })
      ).status,
      401
    );
    let d1Queries = 0;
    const realPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      d1Queries++;
      return realPrepare(sql);
    };
    try {
      assert.equal(
        (await putPart(d1SkipUpload, new Uint8Array(4))).status,
        200
      );
      assert.equal(d1Queries, 0, "PUT action=part never queries D1");
      ownConnection("status='ended',ended_reason='revoked',ended_at=1");
      assert.equal(
        (await fetch(d1SkipUpload.completeUrl, { method: "POST" })).status,
        403
      );
      assert.ok(
        d1Queries > 0,
        "POST action=complete still verifies policy in D1"
      );
    } finally {
      env.DB.prepare = realPrepare;
      ownConnection("status='active',ended_reason=NULL,ended_at=NULL");
    }
    await remote.cancelBulk(d1SkipUpload.transferId);

    // Helper failures send a short code without host paths, and the server keeps it.
    const secret = join(directory, "secret-name.bin");
    const failedExport = async (check) => {
      await writeFile(secret, "abc");
      helperCheck = check;
      const started = await remote.exportFile(secret);
      const local = await helperDone.at(-1);
      helperCheck = async () => {};
      const row = transferRow(started.transferId);
      assert.equal(started.status, "failed");
      assert.equal(row.error, local.error, "the audit log and server agree");
      return row.error;
    };
    assert.equal(
      await failedExport(async () => {
        throw new Error("device_revoked");
      }),
      "device_revoked"
    );
    assert.equal(
      await failedExport(async () => {
        await truncate(secret, 0);
      }),
      "source_file_changed"
    );
    assert.equal(
      await failedExport(async () => {
        throw new TypeError("fetch failed");
      }),
      "bulk_network_error",
      "only deliveries requeue after a network failure"
    );
    const missing = new Error(`ENOENT: no such file, open '${secret}'`);
    missing.code = "ENOENT";
    assert.equal(transferFailure(missing), "file_not_found");
    const aborted = new DOMException("aborted", "AbortError");
    Object.defineProperty(aborted, "cause", {
      value: new Error("folder_access_denied"),
    });
    assert.equal(transferFailure(aborted), "folder_access_denied");
    assert.equal(
      transferFailure(new Error(`could not read ${secret}`)),
      "bulk_transfer_failed",
      "free text never leaves the computer"
    );
    const untrusted = await remote.prepareBulkUpload(3, secret);
    await action(untrusted.uploadUrl, "fail", {
      method: "POST",
      body: JSON.stringify({ error: "/Users/someone/private.txt" }),
    });
    assert.equal(
      transferRow(untrusted.transferId).error,
      "device_transfer_failed"
    );
    const empty = await remote.prepareBulkUpload(3, secret);
    await action(empty.uploadUrl, "fail", { method: "POST" });
    assert.equal(transferRow(empty.transferId).error, "device_transfer_failed");

    // The broker's alarm expires a ready export and releases its staging,
    // then forgets it an hour later.
    await writeFile(source, "abc");
    const expiring = await remote.exportFile(source);
    const expiringKey = `bulk/${deviceId}/${expiring.transferId.slice(37)}`;
    expireNow(expiring.transferId);
    assert.equal((await fetch(expiring.downloadUrl)).status, 410);
    assert.equal(
      (await remote.bulkStatus(expiring.transferId)).status,
      "expired"
    );
    await broker.alarm();
    assert.equal(transferRow(expiring.transferId).status, "expired");
    assert.equal(bucket.objects.has(expiringKey), false);
    assert.equal(
      rows(
        "SELECT count(*) AS count FROM transfer_links WHERE transfer_id = ?",
        expiring.transferId
      )[0].count,
      0,
      "links go with their transfer"
    );
    expireNow(expiring.transferId);
    await broker.alarm();
    assert.equal(transferRow(expiring.transferId), undefined);
    await assert.rejects(
      async () => remote.bulkStatus(expiring.transferId),
      (error) => error.code === "transfer_not_found"
    );

    // Removing the computer aborts open uploads and deletes its staging.
    const open = await remote.prepareBulkUpload(10, join(directory, "o.bin"));
    assert.equal((await putPart(open, new Uint8Array(10))).status, 200);
    await writeFile(source, "kept");
    const kept = await remote.exportFile(source);
    assert.equal(kept.status, "ready");
    const otherKey = `bulk/${secondDevice.deviceId}/${randomUUID()}`;
    bucket.objects.set(otherKey, { bytes: Buffer.from("x") });
    assert.ok(bucket.uploads.size > 0);
    await post("/api/device/revoke", deviceToken, {});
    assert.equal(bucket.uploads.size, 0, "open multipart uploads are aborted");
    assert.deepEqual(
      [...bucket.objects.keys()].filter((key) => key.startsWith("bulk/")),
      [otherKey],
      "only this computer's staging is deleted"
    );
    assert.equal(rows("SELECT count(*) AS count FROM transfers")[0].count, 0);
    await settle();
  } finally {
    globalThis.fetch = helperFetch;
    await rm(directory, { recursive: true, force: true });
    db.close();
  }
  console.log(
    "PASS: DO-owned transfers: export answers when ready, ranges, connection-bound links, uncertain sends never repeat, four on the computer with a FIFO queue that drains itself, offline queuing, 16-transfer and per-agent byte caps, one-shot upload with destination preflight, streamed parts with SHA-256 checks, upload links that never download, offline delivery after reconnect, stall recovery, helper failure codes, alarm expiry and computer removal cleanup"
  );
});
