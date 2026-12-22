import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

// Linux dialogs and the interaction lock are local consent boundaries: Enter
// must never grant, requester text must never become markup, and prompts must
// never overlap or be forgotten before they were shown.
test.skipIf(process.platform !== "linux")("local consent dialogs", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "hither-consent-test-"));
  const state = join(scratch, "state");
  const log = join(scratch, "dialog.jsonl");
  const zenityDir = join(scratch, "zenity");
  const kdialogDir = join(scratch, "kdialog");
  const saved = { ...process.env };
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  try {
    await Promise.all([mkdir(zenityDir), mkdir(kdialogDir)]);
    // The fake records argv and whether the request was already marked seen.
    const fake = `#!${process.execPath}
const { appendFileSync, existsSync } = require("node:fs");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  tool: require("node:path").basename(process.argv[1]),
  args: process.argv.slice(2),
  seen: existsSync(${JSON.stringify(join(state, "extension-notices.json"))}),
}) + "\\n");
if (process.env.HITHER_FAKE_STDOUT) process.stdout.write(process.env.HITHER_FAKE_STDOUT);
process.exit(Number(process.env.HITHER_FAKE_EXIT ?? 0));
`;
    for (const path of [
      join(zenityDir, "zenity"),
      join(kdialogDir, "kdialog"),
    ]) {
      await writeFile(path, fake);
      await chmod(path, 0o755);
    }
    Object.assign(process.env, {
      HITHER_STATE_DIR: state,
      DISPLAY: ":0",
      PATH: zenityDir,
    });
    delete process.env.HITHER_NO_TRAY;
    const calls = async () =>
      (await readFile(log, "utf-8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    const dialog = await import("../../src/helper/consent-dialog.ts");
    const { withInteraction } =
      await import("../../src/helper/local-interaction.ts");
    const { extensionNotifications } =
      await import("../../src/helper/extensions.ts");

    // zenity: refusal is the default button and text is never markup.
    process.env.HITHER_FAKE_EXIT = "0";
    assert.equal(await dialog.ask("<b>evil</b> wants access"), true);
    process.env.HITHER_FAKE_EXIT = "1";
    assert.equal(await dialog.ask("Retry?", "retry"), false);
    process.env.HITHER_FAKE_EXIT = "5";
    assert.equal(await dialog.ask("Timed out"), null, "timeout is no answer");
    await dialog.notify("<i>note</i>");
    const [allow, retry, , notice] = await calls();
    assert.equal(allow.tool, "zenity");
    for (const flag of ["--question", "--no-markup", "--default-cancel"]) {
      assert.ok(allow.args.includes(flag), `zenity question has ${flag}`);
    }
    assert.ok(allow.args.includes("--text=<b>evil</b> wants access"));
    assert.ok(allow.args.includes("--ok-label=Allow"));
    assert.ok(retry.args.includes("--ok-label=Retry"));
    assert.ok(retry.args.includes("--default-cancel"));
    assert.ok(notice.args.includes("--no-markup"));

    // kdialog is the fallback; a radiolist with No preselected makes Enter
    // submit No, and escaped rich text shows tags literally.
    await rm(log, { force: true });
    process.env.PATH = kdialogDir;
    process.env.HITHER_FAKE_EXIT = "0";
    process.env.HITHER_FAKE_STDOUT = "no\n";
    assert.equal(
      await dialog.ask("<b>evil</b> & co\nnext"),
      false,
      "pressing Enter submits the preselected No option"
    );
    process.env.HITHER_FAKE_STDOUT = "yes\n";
    assert.equal(await dialog.ask("<b>evil</b> & co\nnext"), true);
    process.env.HITHER_FAKE_EXIT = "1";
    process.env.HITHER_FAKE_STDOUT = "";
    assert.equal(await dialog.ask("Cancelled"), false);
    process.env.HITHER_FAKE_EXIT = "0";
    process.env.HITHER_FAKE_STDOUT = "unexpected\n";
    assert.equal(await dialog.ask("Unexpected"), null);
    delete process.env.HITHER_FAKE_STDOUT;
    const [kde] = await calls();
    assert.equal(kde.tool, "kdialog");
    assert.deepEqual(kde.args, [
      "--title",
      "Hither",
      "--radiolist",
      "<qt>&lt;b&gt;evil&lt;/b&gt; &amp; co<br>next</qt>",
      "no",
      "No",
      "on",
      "yes",
      "Allow",
      "off",
    ]);
    process.env.PATH = join(scratch, "empty");
    assert.equal(dialog.dialogAvailable(), false);
    assert.equal(await dialog.ask("No tool"), null);

    // Prompts in one process wait for each other.
    const order = [];
    const firstStarted = Promise.withResolvers();
    const firstDone = Promise.withResolvers();
    const first = withInteraction(async () => {
      order.push("first start");
      firstStarted.resolve();
      await firstDone.promise;
      order.push("first end");
    });
    const second = withInteraction(async () => {
      order.push("second start");
    });
    await firstStarted.promise;
    await Promise.resolve();
    assert.deepEqual(order, ["first start"]);
    firstDone.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["first start", "first end", "second start"]);

    // Extension requests: a prompt held by another process leaves the request
    // unseen; the next notice shows it, then marks it seen, then decides.
    const decisions = [];
    const permissions = {
      read: "all",
      write: "all",
      terminal: "sandboxed",
      browser: true,
      desktop: false,
      mcp: false,
    };
    const permissionConnection = {
      grantId: crypto.randomUUID(),
      agentName: "Agent",
      permissions,
      expiresAt: null,
      mcpServers: null,
      folders: { allow: [], block: [] },
      grantedBy: null,
    };
    const permissionWrites = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (request.url === "/api/device/connections") {
          response.setHeader("Content-Type", "application/json");
          response.end(
            JSON.stringify({
              connections: [permissionConnection],
              notifyAgents: true,
              account: null,
            })
          );
          return;
        }
        if (request.url === "/api/device/connections/permissions") {
          const input = JSON.parse(body);
          permissionWrites.push(input.permissions);
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ permissions: input.permissions }));
          return;
        }
        decisions.push({ path: request.url, ...JSON.parse(body) });
        response.setHeader("Content-Type", "application/json");
        response.end("{}");
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const config = {
        url: `http://127.0.0.1:${server.address().port}`,
        deviceId: "device",
        token: "token",
        name: "test",
      };
      const connection = {
        connectionId: "8c6bbd32-4a07-4b4f-9a43-8a1f7a3bb2a1",
        agentName: "Agent‮evil",
        accountName: "a@example.test",
        expiresAt: Date.now() + 3_600_000,
        requestedAt: 1000,
      };
      const notice = extensionNotifications(config, () => {});
      await rm(log, { force: true });
      process.env.PATH = zenityDir;
      process.env.HITHER_FAKE_EXIT = "1";
      const lock = join(state, "interaction.lock");
      await mkdir(lock, { recursive: true });
      await writeFile(join(lock, "pid"), String(holder.pid));
      await notice([connection]);
      assert.deepEqual(await calls(), [], "busy lock shows nothing");
      await assert.rejects(readFile(join(state, "extension-notices.json")));
      await rm(lock, { recursive: true });

      await notice([connection]);
      const [shown] = await calls();
      assert.equal(shown.seen, false, "not seen before the prompt showed");
      assert.ok(shown.args.includes("--default-cancel"));
      assert.ok(
        shown.args.some((arg) => arg.includes("Agent\\u202eevil")),
        "requester name goes through consentLabel"
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(join(state, "extension-notices.json"), "utf-8")
        ),
        { [connection.connectionId]: 1000 }
      );
      assert.deepEqual(decisions, [
        {
          path: "/api/device/extensions/decide",
          connectionId: connection.connectionId,
          decision: "deny",
          requestedAt: 1000,
        },
      ]);
      await notice([connection]);
      assert.equal(
        (await calls()).length,
        1,
        "a seen request is not asked again"
      );
      const { localControl } =
        await import("../../src/helper/local-actions.ts");
      const { startLocalControl, contactHelper } =
        await import("../../src/helper/local-control.ts");
      const close = await startLocalControl(
        localControl(
          async () => config,
          () => "connected"
        )
      );
      try {
        for (const change of [
          { desktop: true },
          { mcp: true },
          { terminal: "full" },
        ]) {
          await rm(log, { force: true });
          const chosen = { ...permissions, ...change };
          for (const exit of ["1", "5"]) {
            process.env.HITHER_FAKE_EXIT = exit;
            await assert.rejects(
              contactHelper("connections.permissions", {
                grantId: permissionConnection.grantId,
                permissions: chosen,
              }),
              /local_approval_denied/
            );
            assert.equal(
              permissionWrites.length,
              0,
              "refusal and failed dialogs cannot send a grant"
            );
          }
          process.env.HITHER_FAKE_EXIT = "0";
          await contactHelper("connections.permissions", {
            grantId: permissionConnection.grantId,
            permissions: chosen,
          });
          assert.deepEqual(permissionWrites.pop(), chosen);
          assert.equal(
            (await calls()).length,
            3,
            "each attempted grant asks locally"
          );
        }
        await rm(log, { force: true });
        process.env.HITHER_FAKE_EXIT = "1";
        await contactHelper("connections.permissions", {
          grantId: permissionConnection.grantId,
          permissions: {
            ...permissions,
            read: "off",
            write: "off",
            terminal: "off",
            browser: false,
          },
        });
        assert.equal(
          permissionWrites.length,
          1,
          "removing access applies without confirmation"
        );
        assert.deepEqual(await calls(), []);
        const platform = Object.getOwnPropertyDescriptor(process, "platform");
        try {
          Object.defineProperty(process, "platform", { value: "win32" });
          const chosen = { ...permissions, read: "off" };
          await contactHelper("connections.permissions", {
            grantId: permissionConnection.grantId,
            permissions: chosen,
          });
          assert.deepEqual(
            permissionWrites.pop(),
            chosen,
            "an unchanged sandboxed Windows Terminal is not escalated by another edit"
          );
          assert.deepEqual(await calls(), []);
        } finally {
          Object.defineProperty(process, "platform", platform);
        }
        permissionConnection.expiresAt = Date.now() + 60_000;
        await assert.rejects(
          contactHelper("connections.permissions", {
            grantId: permissionConnection.grantId,
            permissions: { ...permissions, desktop: true },
          }),
          /lasting_connection_required/
        );
        assert.equal(
          permissionWrites.length,
          1,
          "temporary access cannot gain privileged permissions"
        );
        assert.deepEqual(await calls(), []);
        const revocations = () =>
          decisions.filter((d) => d.path === "/api/device/connections/revoke");
        assert.deepEqual(
          await contactHelper("connections.revoke", {
            grantId: permissionConnection.grantId,
          }),
          { accepted: false }
        );
        assert.equal(
          revocations().length,
          0,
          "refusing removal does not revoke access"
        );
        process.env.HITHER_FAKE_EXIT = "0";
        await contactHelper("connections.revoke", {
          grantId: permissionConnection.grantId,
        });
        assert.equal(revocations().length, 1);
        // The window already asked: no dialog, which here would refuse.
        process.env.HITHER_FAKE_EXIT = "1";
        await contactHelper("connections.revoke", {
          grantId: permissionConnection.grantId,
          confirmed: true,
        });
        assert.equal(revocations().length, 2);
      } finally {
        await close();
      }
    } finally {
      server.close();
    }
  } finally {
    holder.kill();
    process.env = saved;
    await rm(scratch, { recursive: true, force: true });
  }
});
