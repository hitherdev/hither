import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  readdir,
  stat,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

test("journal", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-journal-"));
  process.env.HITHER_STATE_DIR = state;
  // What pairing records when the person approves the test connection here.
  await writeFile(
    join(state, "approvals.json"),
    JSON.stringify({
      grants: {
        test: {
          agentName: "Journal",
          permissions: {
            read: "all",
            write: "all",
            terminal: "sandboxed",
            browser: true,
            mcp: false,
            desktop: false,
          },
          expiresAt: null,
          mcpServers: null,
          folders: { allow: [], block: [] },
        },
      },
      sharing: null,
    })
  );
  // File tools never write inside the helper's state folder.
  const written = await mkdtemp(join(tmpdir(), "hither-journal-files-"));
  try {
    const { capOutput } = await import("../../src/shared/cap-output.ts");
    for (let limit = 140; limit < 160; limit++) {
      const original = "😀".repeat(100);
      const reply = capOutput(
        {
          id: "unicode",
          ok: true,
          result: { stdout: original, stderr: original, bytesDropped: 7 },
        },
        limit
      );
      assert.ok(
        reply.result.stdout.isWellFormed(),
        "stdout cap never starts inside a surrogate pair"
      );
      assert.ok(
        reply.result.stderr.isWellFormed(),
        "stderr cap never starts inside a surrogate pair"
      );
      assert.equal(
        reply.result.bytesDropped,
        7 +
          2 * Buffer.byteLength(original) -
          Buffer.byteLength(reply.result.stdout) -
          Buffer.byteLength(reply.result.stderr),
        "Unicode cap counts actual bytes removed"
      );
      assert.ok(
        Buffer.byteLength(JSON.stringify(reply)) <= limit,
        "Unicode output fits serialized cap"
      );
    }
    const { ResultJournal } = await import("../../src/helper/journal.ts");
    const { deliver } = await import("../../src/helper/delivery.ts");
    const policy = {
      authority: "test",
      permissions: {
        read: "off",
        write: "all",
        terminal: "off",
        browser: false,
        mcp: false,
        desktop: false,
      },
      allow: [],
      block: [],
    };
    const call = (id) => ({
      id,
      operation: "files.write",
      args: { path: join(written, "written"), content: "once" },
      policy,
    });
    const directory = join(state, "bounded");
    const journal = new ResultJournal(directory, {
      count: 2,
      bytes: 2000,
      ageMs: 86_400_000,
      resultBytes: 200,
    });
    await journal.receive(call("one"));
    assert.equal(
      (await journal.resolve("one", "test", policy.permissions)).state,
      "running"
    );
    await journal.transition("one", "finished", {
      id: "one",
      ok: true,
      result: { sessionId: "one", stdout: "x".repeat(300) },
    });
    const capped = await journal.resolve("one", "test", policy.permissions);
    assert.equal(capped.resultTruncated, true);
    assert.equal(capped.reply.ok, true);
    assert.equal(
      capped.reply.result.sessionId,
      "one",
      "truncating output preserves the exec handle"
    );
    assert.equal(
      (await journal.resolve("one", "other", policy.permissions)).state,
      "unknown"
    );
    await assert.rejects(journal.receive(call("one")), /duplicate_request_id/);
    for (const id of ["two", "three"]) {
      await journal.receive(call(id));
      await journal.transition(id, "finished", { id, ok: true });
    }
    assert.equal(
      (await readdir(directory)).length,
      3,
      "undelivered results exceed the count cap"
    );
    const reloaded = new ResultJournal(directory, {
      count: 2,
      bytes: 1,
      ageMs: 86_400_000,
      resultBytes: 200,
    });
    assert.equal(
      (await reloaded.resolve("one", "test", policy.permissions)).state,
      "finished",
      "undelivered results survive restart and count/byte caps"
    );
    assert.equal(
      (
        await reloaded.resolve("one", "test", {
          ...policy.permissions,
          write: "off",
        })
      ).reason,
      "permission_removed",
      "same-authority permission removal differs from no receipt"
    );
    assert.equal(
      (
        await reloaded.resolve("one", "other", {
          ...policy.permissions,
          write: "off",
        })
      ).reason,
      "not_found",
      "other authorities cannot discover receipts"
    );
    await journal.confirmDelivery("one");
    const files = await readdir(directory);
    assert.ok(files.length <= 2);
    let bytes = 0;
    for (const name of files) {
      bytes += (await stat(join(directory, name))).size;
    }
    assert.ok(bytes <= 2000);
    assert.equal(
      (await journal.resolve("one", "test", policy.permissions)).state,
      "unknown"
    );
    const queuedJournal = new ResultJournal(join(state, "queued"));
    await queuedJournal.receive({
      ...call("noisy"),
      operation: "shell.exec",
      queuedTerminal: true,
    });
    const metadata = {
      status: "completed",
      exitCode: 1,
      signal: null,
      sessionId: "noisy",
      cursor: 900_000,
    };
    const stdout = `${"\u001B😀".repeat(180_000)}error tail`;
    const stderr = `${"😀".repeat(300_000)}stderr tail`;
    await queuedJournal.transition("noisy", "finished", {
      id: "noisy",
      ok: true,
      result: {
        ...metadata,
        stdout,
        stderr,
        bytesDropped: 37,
        truncated: true,
      },
    });
    const [noisy] = await new ResultJournal(
      join(state, "queued")
    ).queuedReplies();
    for (const [key, value] of Object.entries(metadata)) {
      assert.equal(
        noisy.result[key],
        value,
        `Journal truncation preserves ${key}`
      );
    }
    assert.equal(
      noisy.result.truncated,
      true,
      "Queued replay carries truncation"
    );
    assert.ok(
      noisy.result.stdout.endsWith("error tail"),
      "Journal retains stdout tail"
    );
    assert.ok(
      noisy.result.stderr.endsWith("stderr tail"),
      "Journal retains stderr tail"
    );
    assert.equal(
      noisy.result.bytesDropped,
      37 +
        Buffer.byteLength(stdout) +
        Buffer.byteLength(stderr) -
        Buffer.byteLength(noisy.result.stdout) -
        Buffer.byteLength(noisy.result.stderr),
      "Journal adds actual UTF-8 bytes removed from both streams"
    );
    assert.ok(
      noisy.result.stdout.isWellFormed(),
      "stdout tail preserves surrogate pairs"
    );
    assert.ok(
      noisy.result.stderr.isWellFormed(),
      "stderr tail preserves surrogate pairs"
    );
    assert.equal(
      "resultTruncated" in noisy.result,
      false,
      "Terminal uses existing truncation fields"
    );
    assert.ok(
      Buffer.byteLength(JSON.stringify(noisy)) <= 1_500_000,
      "Escaped reply fits journal cap"
    );
    const expired = await deliver(
      { ...call("expired"), deadline: Date.now() - 1 },
      {}
    );
    assert.equal(expired.error, "deadline_expired");
    await assert.rejects(readFile(join(written, "written")), {
      code: "ENOENT",
    });
    // A call admitted after its deadline, for example behind a slow journal
    // write, is recorded as refused and never runs.
    const slow = new ResultJournal(join(state, "slow"));
    const late = { ...call("late"), deadline: Date.now() + 60_000 };
    const gate = Promise.withResolvers();
    const blocker = slow.serialize(async () => await gate.promise);
    const receiving = slow.receive(late);
    late.deadline = Date.now() - 1;
    gate.resolve();
    assert.equal(await receiving, "refused_expired");
    await blocker;
    const refused = await slow.resolve("late", "test", policy.permissions);
    assert.equal(refused.state, "refused_expired");
    assert.equal(refused.reply.error, "deadline_expired");
    const resolve = async (id) =>
      await deliver(
        {
          id: crypto.randomUUID(),
          operation: "request.resolve",
          args: { requestId: id },
          policy,
        },
        {}
      );
    assert.equal((await resolve("expired")).result.state, "refused_expired");
    assert.equal((await deliver(call("done"), {})).ok, true);
    assert.equal((await resolve("done")).result.state, "finished");
    assert.equal(
      (await deliver(call("done"), {})).error,
      "duplicate_request_id"
    );
    const beforeReads = await readdir(join(state, "results"));
    for (const operation of [
      "files.read",
      "files.stat",
      "files.list",
      "files.search",
      "shell.read",
      "shell.status",
      "shell.list",
    ]) {
      await deliver({ ...call(`read-${operation}`), operation }, {});
      assert.equal(
        (await resolve(`read-${operation}`)).result.state,
        "unknown"
      );
    }
    for (const [operation, names] of Object.entries({
      "browser.call": [
        "tools/list",
        "tools/describe",
        "profiles/list",
        "take_snapshot",
        "take_screenshot",
        "list_pages",
        "list_console_messages",
        "list_network_requests",
      ],
      "desktop.call": [
        "tools/list",
        "tools/describe",
        "desktop_snapshot",
        "desktop_screenshot",
      ],
    })) {
      for (const name of names) {
        await deliver(
          {
            ...call(`read-${operation}-${name.replace("/", "-")}`),
            operation,
            args: { name, arguments: {} },
          },
          {}
        );
      }
    }
    assert.deepEqual(await readdir(join(state, "results")), beforeReads);
    // Checks that change nothing write no receipt either.
    const checks = [
      [
        "upload-preflight",
        "bulk.upload",
        { path: join(written, "preflight.bin"), size: 1 },
        policy,
      ],
      [
        "browser-profiles",
        "browser.call",
        { name: "profiles/list" },
        { ...policy, permissions: { ...policy.permissions, browser: true } },
      ],
    ];
    for (const [id, operation, args, checkPolicy] of checks) {
      const reply = await deliver(
        { ...call(id), operation, args, policy: checkPolicy },
        {}
      );
      assert.equal(reply.ok, true, reply.error);
      assert.equal((await resolve(id)).result.state, "unknown");
    }
    assert.deepEqual(
      await readdir(join(state, "results")),
      beforeReads,
      "upload preflight and profile listing leave no receipt"
    );
    for (const args of [
      { name: "take_screenshot", arguments: { filePath: "out.png" } },
      { name: "take_screenshot", arguments: { output: "out.png" } },
      { name: "unknown_tool", arguments: {} },
    ]) {
      const invocation = {
        ...call(`save-${args.name}-${Object.keys(args.arguments).join("")}`),
        operation: "browser.call",
        args,
      };
      await deliver(invocation, {});
      assert.equal(
        (await deliver(invocation, {})).error,
        "duplicate_request_id"
      );
    }
    const age = new ResultJournal(join(state, "age"), {
      count: 2,
      bytes: 2000,
      ageMs: 0,
      resultBytes: 200,
    });
    await age.receive(call("old"));
    assert.equal(
      (await age.resolve("old", "test", policy.permissions)).state,
      "running",
      "running receipts survive the age limit"
    );
    await age.transition("old", "received");
    assert.equal(
      (await age.resolve("old", "test", policy.permissions)).state,
      "received",
      "received receipts also survive age pruning"
    );
    const nextBoot = new ResultJournal(join(state, "age"), {
      count: 2,
      bytes: 2000,
      ageMs: 0,
      resultBytes: 200,
    });
    assert.equal(
      (await nextBoot.resolve("old", "test", policy.permissions)).reason,
      "not_found",
      "receipts from an earlier boot age out instead of staying forever"
    );
    assert.deepEqual(
      await readdir(join(state, "age")),
      [],
      "the dead receipt's file is removed"
    );
    const agedFinishedDir = join(state, "aged-finished");
    const agedFinished = new ResultJournal(agedFinishedDir);
    await agedFinished.receive(call("unconfirmed"));
    await agedFinished.transition("unconfirmed", "finished", {
      id: "unconfirmed",
      ok: true,
    });

    const agedRestart = new ResultJournal(agedFinishedDir, {
      count: 2,
      bytes: 2000,
      ageMs: 0,
      resultBytes: 200,
    });
    assert.equal(
      (await agedRestart.resolve("unconfirmed", "test", policy.permissions))
        .reason,
      "not_found",
      "unconfirmed finished replies expire by age across restart"
    );
    const longRunning = new ResultJournal(join(state, "long-running"), {
      count: 1,
      bytes: 1,
      ageMs: 0,
      resultBytes: 200,
    });
    await longRunning.receive({
      ...call("long-command"),
      operation: "shell.exec",
      queuedTerminal: true,
    });
    const terminalPermissions = {
      ...policy.permissions,
      terminal: "sandboxed",
    };
    await longRunning.cleanup();
    assert.equal(
      (await longRunning.resolve("long-command", "test", terminalPermissions))
        .state,
      "running",
      "an old running command remains resolvable across age, count and byte pruning"
    );
    await assert.rejects(
      longRunning.receive({
        ...call("long-command"),
        operation: "shell.exec",
        queuedTerminal: true,
      }),
      /duplicate_request_id/,
      "an old running command cannot be admitted again"
    );
    await longRunning.transition("long-command", "finished", {
      id: "long-command",
      ok: true,
    });
    assert.equal(
      (await longRunning.resolve("long-command", "test", terminalPermissions))
        .reason,
      "not_found",
      "age pruning resumes after the command finishes"
    );
    const crashedDir = join(state, "crash");
    const first = new ResultJournal(crashedDir);
    await first.receive(call("crash"));
    const restarted = new ResultJournal(crashedDir);
    assert.equal(
      (await restarted.resolve("crash", "test", policy.permissions)).reason,
      "helper_restarted"
    );
    const byteDir = join(state, "bytes");
    const byteBound = new ResultJournal(byteDir, {
      count: 20,
      bytes: 500,
      ageMs: 86_400_000,
      resultBytes: 200,
    });
    for (const id of ["a", "b", "c"]) {
      await byteBound.receive(call(id));
      await byteBound.transition(id, "finished", {
        id,
        ok: true,
        result: "x".repeat(100),
      });
    }
    let retainedBytes = 0;
    for (const file of await readdir(byteDir)) {
      retainedBytes += (await stat(join(byteDir, file))).size;
    }
    assert.ok(retainedBytes > 500, "undelivered results exceed the byte cap");
    for (const id of ["a", "b", "c"]) {
      await byteBound.confirmDelivery(id);
    }
    await byteBound.cleanup();
    assert.equal(
      (await byteBound.resolve("a", "test", policy.permissions)).state,
      "unknown"
    );
    const terminalReload = new ResultJournal(directory, {
      count: 2,
      bytes: 2000,
      ageMs: 86_400_000,
      resultBytes: 200,
    });
    assert.equal(
      (await terminalReload.resolve("three", "test", policy.permissions)).state,
      "finished"
    );
    const results = join(state, "results");
    await rm(results, { recursive: true, force: true });
    await writeFile(results, "blocks journal directory creation");
    const failedUpload = await deliver(
      {
        ...call("journal-upload-failure"),
        operation: "bulk.upload",
        args: {
          path: join(state, "upload.bin"),
          size: 1,
          transferId: crypto.randomUUID(),
          endpoint: "/api/transfers/unused",
        },
      },
      {}
    );
    assert.equal(failedUpload.ok, false);
    assert.equal(failedUpload.error, "file_not_found");
    assert.equal(JSON.stringify(failedUpload).includes(state), false);
    console.log(
      "PASS: journal retains undelivered results across caps and restart, prunes delivered results, rejects duplicates and refuses expired work"
    );
  } finally {
    await rm(state, { recursive: true, force: true });
    await rm(written, { recursive: true, force: true });
  }
});
