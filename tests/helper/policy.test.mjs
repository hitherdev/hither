import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { checkFilePath, checkOperation } from "../../src/helper/policy.ts";

test("policy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hither-policy-"));
  try {
    assert.throws(
      () =>
        checkOperation(
          {
            permissions: {
              read: "off",
              write: "off",
              terminal: "full",
              browser: false,
              mcp: false,
              desktop: false,
            },
            temporary: true,
          },
          "shell.exec"
        ),
      /temporary_permission_denied/
    );
    assert.throws(
      () =>
        checkOperation(
          {
            permissions: {
              read: "off",
              write: "off",
              terminal: "off",
              browser: false,
              mcp: true,
              desktop: false,
            },
            temporary: true,
          },
          "mcp.call"
        ),
      /temporary_permission_denied/
    );
    const allowed = join(dir, "shared");
    const privateDir = join(allowed, "private");
    assert.throws(
      () =>
        checkOperation(
          {
            permissions: {
              read: "off",
              write: "off",
              terminal: "off",
              browser: false,
              mcp: false,
              desktop: true,
            },
            temporary: true,
          },
          "desktop.call"
        ),
      /temporary_permission_denied/,
      "The helper refuses desktop on temporary connections"
    );
    const outside = join(dir, "other");
    for (const path of [allowed, privateDir, outside]) {
      await mkdir(path, { recursive: true });
    }
    await symlink(outside, join(allowed, "escape"));
    await symlink(privateDir, join(allowed, "alias"));
    await symlink(join(outside, "missing.txt"), join(allowed, "dangling"));
    for (const operation of [
      "shell.start",
      "shell.read",
      "shell.write",
      "shell.status",
      "shell.kill",
      "shell.list",
    ]) {
      assert.throws(
        () =>
          checkOperation(
            {
              permissions: {
                read: "off",
                write: "off",
                terminal: "full",
                browser: false,
                mcp: false,
                desktop: false,
              },
              temporary: true,
            },
            operation
          ),
        /temporary_permission_denied/
      );
      checkOperation(
        {
          permissions: {
            read: "off",
            write: "off",
            terminal: "sandboxed",
            browser: false,
            mcp: false,
            desktop: false,
          },
          temporary: true,
        },
        operation
      );
    }
    const policy = {
      permissions: {
        read: "selected",
        write: "off",
        terminal: "sandboxed",
        browser: false,
        mcp: false,
        desktop: false,
      },
      allow: [allowed],
      block: [privateDir],
      authority: "grant-1",
    };
    await checkFilePath(policy, join(allowed, "new", "file.txt"));
    for (const path of [
      join(outside, "file"),
      join(allowed, "..", "other", "file"),
      join(privateDir, "file"),
      join(allowed, "escape", "file"),
      join(allowed, "alias", "file"),
      join(allowed, "dangling"),
    ]) {
      await assert.rejects(
        async () => await checkFilePath(policy, path),
        /folder_access_denied/
      );
    }
    await assert.rejects(
      async () =>
        await checkFilePath({ ...policy, allow: [] }, join(allowed, "file")),
      /folder_access_denied/
    );
    const readAll = {
      ...policy,
      permissions: { ...policy.permissions, read: "all", write: "selected" },
    };
    await checkFilePath(readAll, join(outside, "file"));
    await checkFilePath(readAll, join(allowed, "file"), "write");
    await assert.rejects(
      async () => await checkFilePath(readAll, join(outside, "file"), "write"),
      /folder_access_denied/,
      "read all with write selected keeps writes inside allowed folders"
    );
    for (const path of [
      join(privateDir, "file"),
      join(allowed, "alias", "f"),
    ]) {
      await assert.rejects(
        async () => await checkFilePath(readAll, path),
        /folder_access_denied/,
        "all never reaches a blocked folder, directly or through a symlink"
      );
    }
    await assert.rejects(
      async () =>
        await checkFilePath(
          { ...readAll, permissions: { ...readAll.permissions, read: "off" } },
          join(allowed, "file")
        ),
      /device_operation_not_allowed/
    );
    const project = join(dir, "project");
    await mkdir(project);
    for (const name of [".env", ".env.local", ".env.production"]) {
      await assert.rejects(
        async () => await checkFilePath(readAll, join(project, name)),
        /^Error: secret_path_blocked/,
        `${name} is blocked by default`
      );
    }
    for (const name of [".env.example", ".env.sample", "env.ts", ".envrc"]) {
      await checkFilePath(readAll, join(project, name));
    }
    await checkFilePath(readAll, join(project, ".env"), "entry");
    // A path beneath a regular file (ENOTDIR) resolves like a missing path.
    await writeFile(join(project, "plain"), "");
    await checkFilePath(readAll, join(project, "plain", "child"));
    await symlink(join(project, "plain", "child"), join(project, "under.txt"));
    await checkFilePath(readAll, join(project, "under.txt"));
    const keys = join(homedir(), ".ssh", "id_ed25519");
    await symlink(keys, join(project, "notes.txt"));
    await symlink(join(project, ".env"), join(project, "config.txt"));
    for (const path of [
      keys,
      join(project, "notes.txt"),
      join(project, "config.txt"),
    ]) {
      await assert.rejects(
        async () => await checkFilePath(readAll, path),
        /^Error: secret_path_blocked/,
        "default blocks apply to where a symlink leads"
      );
    }
    assert.throws(
      () => checkOperation(policy, "files.write"),
      /device_operation_not_allowed/
    );
    checkOperation(policy, "shell.exec");
    console.log(
      "PASS: selected/blocked folders, path traversal, symlink escapes, missing write targets, operation scopes"
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
