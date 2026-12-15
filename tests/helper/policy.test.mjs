import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vite-plus/test";

import { checkFilePath, checkOperation } from "../../src/helper/policy.ts";

test.each(["EPERM", "EACCES"])(
  "unreadable default folders do not block unrelated file operations (%s)",
  async (code) => {
    const dir = await mkdtemp(join(tmpdir(), "hither-policy-denied-"));
    vi.stubEnv("HITHER_STATE_DIR", join(dir, "state"));
    const privateDir = join(dir, "private");
    const physicalDir = join(dir, "private-target");
    const opaqueDir = join(dir, "opaque");
    const deniedTarget = join(dir, "denied.txt");
    const safeFile = join(dir, "safe.txt");
    vi.doMock("../../src/helper/default-blocks.ts", async (original) => ({
      ...(await original()),
      privatePaths: [privateDir, opaqueDir],
    }));
    vi.resetModules();
    vi.doMock("../../src/helper/files/access.ts", async (original) => ({
      ...(await original()),
      async realpath(path) {
        if ([privateDir, opaqueDir, deniedTarget].includes(path)) {
          throw Object.assign(new Error("permission denied"), { code });
        }
        return await realpath(path);
      },
    }));
    try {
      await mkdir(physicalDir);
      await mkdir(opaqueDir);
      const alias = join(dir, "alias");
      await symlink(physicalDir, privateDir, "junction");
      await symlink(opaqueDir, alias, "junction");
      await writeFile(safeFile, "fixture");
      for (const root of [physicalDir, opaqueDir]) {
        await writeFile(join(root, "blocked.txt"), "fixture");
      }
      const { checkFilePath } = await import("../../src/helper/policy.ts");
      await checkFilePath(undefined, safeFile, "read");
      await checkFilePath(undefined, join(dir, "new.txt"), "write");
      for (const root of [privateDir, physicalDir, opaqueDir, alias]) {
        await assert.rejects(
          checkFilePath(undefined, join(root, "blocked.txt")),
          /secret_path_blocked/
        );
      }
      await assert.rejects(checkFilePath(undefined, deniedTarget), { code });
    } finally {
      vi.doUnmock("../../src/helper/files/access.ts");
      vi.doUnmock("../../src/helper/default-blocks.ts");
      vi.resetModules();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  }
);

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

// The helper's own record of what was approved at the machine. The Worker
// always sends a policy within it, so only forged policies reach these checks.
test("helper refuses authority the machine never approved", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-approvals-"));
  const work = await mkdtemp(join(tmpdir(), "hither-approvals-work-"));
  vi.stubEnv("HITHER_STATE_DIR", state);
  vi.resetModules();
  try {
    const { deliver } = await import("../../src/helper/delivery.ts");
    const { recordGrant, recordSharing } =
      await import("../../src/helper/approvals.ts");
    const target = join(work, "target.txt");
    await writeFile(target, "x");
    const none = {
      read: "off",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    };
    const stat = async (policy) =>
      await deliver(
        {
          id: crypto.randomUUID(),
          operation: "files.stat",
          args: { path: target },
          policy: { allow: [], block: [], ...policy },
        },
        {}
      );
    const read = { ...none, read: "all" };
    assert.equal(
      (await stat({ authority: "missing", permissions: read })).error,
      "local_approval_required",
      "no record, no access"
    );
    assert.equal(
      (await deliver({ id: "bare", operation: "files.stat", args: {} }, {}))
        .error,
      "permission_required",
      "a call without a policy is refused"
    );

    await recordGrant("direct", {
      agentName: "Direct",
      permissions: read,
      expiresAt: null,
      mcpServers: null,
      folders: { allow: [], block: [] },
    });
    assert.equal(
      (await stat({ authority: "direct", permissions: read })).ok,
      true
    );
    for (const wider of [
      { ...read, write: "all" },
      { ...read, terminal: "sandboxed" },
      { ...read, desktop: true },
      { ...read, mcp: true },
    ]) {
      assert.equal(
        (await stat({ authority: "direct", permissions: wider })).error,
        "exceeds_local_approval",
        JSON.stringify(wider)
      );
    }

    await recordGrant("temporary", {
      agentName: "Guest",
      permissions: read,
      expiresAt: Date.now() + 3_600_000,
      mcpServers: null,
      folders: { allow: [], block: [] },
    });
    assert.equal(
      (await stat({ authority: "temporary", permissions: read })).error,
      "local_approval_expired",
      "temporary access is never presented as lasting"
    );
    assert.equal(
      (
        await stat({
          authority: "temporary",
          permissions: read,
          temporary: true,
        })
      ).ok,
      true
    );
    await recordGrant("ended", {
      agentName: "Guest",
      permissions: read,
      expiresAt: Date.now() - 3_600_000,
      mcpServers: null,
      folders: { allow: [], block: [] },
    });
    assert.equal(
      (await stat({ authority: "ended", permissions: read, temporary: true }))
        .error,
      "local_approval_expired"
    );

    const shared = await recordSharing(
      "account-a",
      { ...read, mcp: true },
      [{ id: "notes-1", name: "Notes" }],
      { allow: [], block: [] }
    );
    const remote = async (trust, { permissions = read, mcpServers } = {}) =>
      await stat({ authority: "remote", permissions, trust, mcpServers });
    const current = { account: "account-a", revision: shared.revision };
    assert.equal((await remote(current)).ok, true);
    assert.equal(
      (await remote({ ...current, revision: shared.revision - 1 })).error,
      "local_approval_required",
      "an obsolete revision stops"
    );
    assert.equal(
      (await remote({ ...current, account: "account-b" })).error,
      "local_approval_required",
      "another account is never trusted"
    );
    assert.equal(
      (await remote(current, { permissions: { ...read, write: "all" } })).error,
      "exceeds_local_approval"
    );
    assert.equal(
      (
        await remote(current, {
          permissions: { ...read, mcp: true },
          mcpServers: ["notes-1"],
        })
      ).ok,
      true
    );
    for (const servers of [["payroll-2"], undefined]) {
      assert.equal(
        (
          await remote(current, {
            permissions: { ...read, mcp: true },
            mcpServers: servers,
          })
        ).error,
        "exceeds_local_approval",
        "only servers marked shareable, and only by name"
      );
    }
    // Folder rules approved here bind by resolved path: an account may allow
    // less or block more, never another or a wider folder, a link out of an
    // approved one, or lift a block.
    const projects = join(work, "projects");
    const inner = join(projects, "app");
    const secret = join(projects, "secret");
    const other = join(work, "other");
    for (const folder of [inner, secret, other]) {
      await mkdir(folder, { recursive: true });
    }
    await symlink(other, join(projects, "escape"));
    const selected = { ...none, read: "selected" };
    await recordGrant("folders", {
      agentName: "Folders",
      permissions: selected,
      expiresAt: null,
      mcpServers: null,
      folders: { allow: [projects], block: [secret] },
    });
    const file = join(inner, "file.txt");
    await writeFile(file, "x");
    const foldered = async (allow, block, permissions = selected) =>
      await deliver(
        {
          id: crypto.randomUUID(),
          operation: "files.stat",
          args: { path: file },
          policy: { authority: "folders", permissions, allow, block },
        },
        {}
      );
    assert.equal((await foldered([projects], [secret])).ok, true);
    assert.equal(
      (await foldered([inner], [secret])).ok,
      true,
      "a narrower allowed folder"
    );
    assert.equal(
      (await foldered([projects], [projects])).error,
      "folder_access_denied",
      "a wider block passes approval"
    );
    for (const [allow, block, why] of [
      [[work], [secret], "a wider allowed folder"],
      [[other], [secret], "another folder"],
      [[join(projects, "escape")], [secret], "a link out of an approved one"],
      [
        [`${projects}/../other`],
        [secret],
        "another spelling of another folder",
      ],
      [[projects], [], "a removed block"],
      [[projects], [inner], "a block moved elsewhere"],
    ]) {
      assert.equal(
        (await foldered(allow, block)).error,
        "exceeds_local_approval",
        why
      );
    }
    // Approved for every folder: any selection narrows, blocks still hold.
    await recordGrant("folders", {
      agentName: "Folders",
      permissions: read,
      expiresAt: null,
      mcpServers: null,
      folders: { allow: [], block: [secret] },
    });
    assert.equal(
      (await foldered([other], [secret])).error,
      "folder_access_denied"
    );
    assert.equal(
      (await foldered([], [], read)).error,
      "exceeds_local_approval",
      "dropping an approved block under all folders"
    );

    const stopped = await recordSharing("account-a", null, [], {
      allow: [],
      block: [],
    });
    assert.equal(
      (await remote({ account: "account-a", revision: stopped.revision }))
        .error,
      "local_approval_required",
      "stopping remote approvals ends every remote grant here"
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(state, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  }
});
