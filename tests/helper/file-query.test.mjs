import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vite-plus/test";

test("file query", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-files-"));
  const cleanup = [state];
  process.env.HITHER_STATE_DIR = state;
  try {
    const { operate } = await import("../../src/helper/operations.ts");
    // The state directory is a default secret block, so data lives beside it.
    const data = await mkdtemp(join(tmpdir(), "hither-files-data-"));
    cleanup.push(data);
    const root = join(data, "files");
    await mkdir(root);
    const policy = {
      authority: "test",
      permissions: {
        read: "selected",
        write: "off",
        terminal: "off",
        browser: false,
        mcp: false,
        desktop: false,
      },
      allow: [root],
      block: [],
    };
    const call = async (operation, args) => {
      const reply = await operate(
        { id: crypto.randomUUID(), operation, args, policy },
        {}
      );
      assert.equal(reply.ok, true, reply.error);
      return reply.result;
    };
    const path = join(root, "text");
    await writeFile(path, "one\ntwo\nthree\nfour\n");
    const preflight = await operate(
      {
        id: crypto.randomUUID(),
        operation: "bulk.upload",
        args: { path: join(path, "child"), size: 1 },
        policy: {
          ...policy,
          permissions: { ...policy.permissions, write: "all" },
        },
      },
      {}
    );
    assert.equal(preflight.ok, false);
    assert.match(preflight.error, /^[a-z]+(?:_[a-z]+)+$/);
    assert.equal(preflight.error.includes(state), false);
    const first = await call("files.read", { path, offset: 1, limit: 1 });
    assert.equal(first.content, "two\n");
    assert.equal(first.status, "partial");
    assert.ok(first.cursor);
    const rest = await call("files.read", { path, cursor: first.cursor });
    assert.equal(rest.content, "three\nfour\n");
    assert.equal(rest.status, "complete");
    assert.equal(
      (await call("files.read", { path, tail: true, limit: 2 })).content,
      "three\nfour"
    );
    // A page limit that falls inside a multibyte character must not split it.
    const wide = join(root, "wide");
    const wideText = `a${"\u{1F600}".repeat(300_000)}`;
    await writeFile(wide, wideText);
    let joined = "";
    let page = { cursor: undefined };
    do {
      page = await call("files.read", { path: wide, cursor: page.cursor });
      assert.ok(
        !page.content.includes("\uFFFD"),
        "forward page split a character"
      );
      joined += page.content;
    } while (page.cursor);
    assert.equal(joined, wideText);
    // Reading backwards keeps every byte, including a line longer than a page.
    const tailText = `b${"\u{1F600}".repeat(300_000)}\nend\n`;
    await writeFile(wide, tailText);
    const pages = [];
    page = { cursor: undefined };
    do {
      page = await call("files.read", {
        path: wide,
        tail: true,
        limit: 5,
        cursor: page.cursor,
      });
      assert.ok(
        !page.content.includes("\uFFFD"),
        "tail page split a character"
      );
      pages.unshift(page);
    } while (page.cursor);
    assert.equal(pages.at(-1).content, "end");
    assert.equal(pages.at(-1).status, "partial");
    assert.equal(pages.at(-2).status, "truncated");
    assert.equal(pages[0].status, "complete");
    const longLine = pages
      .slice(0, -1)
      .map((p) => p.content)
      .join("");
    assert.equal(`${longLine}\nend\n`, tailText);
    // Globs match paths relative to the listed folder and filter before the
    // limit, so every page holds matches and the cursor reaches all of them.
    const tree = join(data, "tree");
    await mkdir(join(tree, "src", "deep"), { recursive: true });
    for (const name of ["a.py", "b.py", "c.txt", "src/x.ts", "src/y.ts"]) {
      await writeFile(join(tree, name), "");
    }
    await writeFile(join(tree, "src", "deep", "z.ts"), "");
    const treePolicy = { ...policy, allow: [tree] };
    const list = async (args) => {
      const reply = await operate(
        {
          id: crypto.randomUUID(),
          operation: "files.list",
          args: { path: tree, ...args },
          policy: treePolicy,
        },
        {}
      );
      assert.equal(reply.ok, true, reply.error);
      return reply.result;
    };
    const relativeNames = (result) =>
      result.entries
        .map((e) => e.path.slice(tree.length + 1).replaceAll("\\", "/"))
        .toSorted();
    assert.deepEqual(relativeNames(await list({ glob: "*.py" })), [
      "a.py",
      "b.py",
    ]);
    assert.deepEqual(relativeNames(await list({ glob: "src/*.ts" })), [
      "src/x.ts",
      "src/y.ts",
    ]);
    assert.deepEqual(relativeNames(await list({ glob: "**/*.ts" })), [
      "src/deep/z.ts",
      "src/x.ts",
      "src/y.ts",
    ]);
    const paged = [];
    let cursor;
    do {
      const result = await list({ glob: "**/*.ts", limit: 1, cursor });
      assert.ok(result.entries.length <= 1);
      if (result.cursor) {
        assert.equal(result.entries.length, 1, "glob page is not sparse");
      }
      paged.push(...relativeNames(result));
      cursor = result.cursor;
    } while (cursor);
    assert.deepEqual(
      paged.toSorted((a, b) => a.localeCompare(b)),
      ["src/deep/z.ts", "src/x.ts", "src/y.ts"]
    );
    await writeFile(join(root, "binary"), Buffer.from([0, 1, 2]));
    await writeFile(join(data, "secret"), "needle");
    await symlink(join(data, "secret"), join(root, "escape"));
    const listing = await call("files.list", { path: root, limit: 1 });
    assert.equal(listing.entries.length, 1);
    assert.ok(listing.cursor);
    const compact = JSON.parse(
      Buffer.from(listing.cursor, "base64url").toString("utf-8")
    );
    assert.ok(
      Array.isArray(compact.stack[0]),
      "walk cursors encode frames as compact tuples"
    );
    const verbose = {
      stack: compact.stack.map(([name, index]) => ({ name, index })),
    };
    assert.ok(
      listing.cursor.length <
        Buffer.from(JSON.stringify(verbose)).toString("base64url").length,
      "compact cursor is shorter without server state"
    );
    assert.equal(listing.status, "partial");
    const wideDirectory = join(root, "wideDirectory");
    await mkdir(wideDirectory);
    for (let batch = 0; batch < 101; batch++) {
      await Promise.all(
        Array.from({ length: 100 }, async (_, index) =>
          writeFile(join(wideDirectory, `${batch}-${index}`), "")
        )
      );
    }
    // Hold the wall clock to test the entry limit independently of machine load.
    const searchClock = Date.now;
    const searchStarted = searchClock();
    Date.now = () => searchStarted;
    try {
      const noMatches = await call("files.search", {
        path: wideDirectory,
        query: "absent",
        mode: "names",
      });
      assert.equal(
        noMatches.cursor,
        undefined,
        "an empty search continues beyond the walk entry page within its time budget"
      );
    } finally {
      Date.now = searchClock;
    }
    await rm(wideDirectory, { recursive: true });

    // Descending into a folder never reopens and rereads its parent: work
    // grows with the tree, and no folder stays open after a page, complete or not.
    const siblings = join(root, "siblings");
    await mkdir(siblings);
    for (let index = 0; index < 100; index++) {
      await mkdir(join(siblings, String(index)));
    }
    const { Dir } = await import("node:fs");
    const { read: originalRead, close: originalClose } = Dir.prototype;
    const iterate = Dir.prototype[Symbol.asyncIterator];
    const opened = new Set();
    let reads = 0;
    Dir.prototype.read = function read(...args) {
      reads++;
      opened.add(this);
      return originalRead.apply(this, args);
    };
    Dir.prototype[Symbol.asyncIterator] = async function* countedEntries() {
      opened.add(this);
      for await (const entry of iterate.call(this)) {
        reads++;
        yield entry;
      }
      reads++;
    };
    Dir.prototype.close = function close(...args) {
      opened.delete(this);
      return originalClose.apply(this, args);
    };
    try {
      const walked = await call("files.search", {
        path: siblings,
        mode: "names",
        query: "absent",
        depth: 2,
      });
      assert.equal(walked.status, "complete");
      // 100 entries and an end in the parent, an end in each child.
      assert.equal(reads, 201, "a wide tree reads each entry once");
      assert.equal(opened.size, 0, "a complete walk closes every folder");
      reads = 0;
      let page = await call("files.list", {
        path: siblings,
        depth: 2,
        limit: 7,
      });
      assert.equal(opened.size, 0, "a partial page closes every folder");
      const listed = [...page.entries];
      while (page.cursor) {
        page = await call("files.list", {
          path: siblings,
          depth: 2,
          limit: 7,
          cursor: page.cursor,
        });
        listed.push(...page.entries);
        assert.equal(opened.size, 0);
      }
      assert.equal(new Set(listed.map((e) => e.path)).size, 100);
      assert.equal(listed.length, 100, "pages neither repeat nor drop entries");
    } finally {
      Dir.prototype.read = originalRead;
      Dir.prototype.close = originalClose;
      Dir.prototype[Symbol.asyncIterator] = iterate;
    }
    await rm(siblings, { recursive: true });

    const search = await call("files.search", { path: root, query: "absent" });
    assert.equal(search.matches.length, 0);
    assert.equal(search.status, "partial");
    assert.ok(search.skipped.some((s) => s.reason === "binary"));
    assert.ok(search.skipped.some((s) => s.reason === "folder_access_denied"));
    const unicodePath = join(root, "unicode-search.txt");
    await writeFile(unicodePath, "first\npréfix café\r\nlast café");
    const unicodeSearch = await call("files.search", {
      path: root,
      query: "café",
    });
    assert.deepEqual(
      unicodeSearch.matches.find((match) => match.path === unicodePath),
      { path: unicodePath, line: 2, text: "préfix café\r" },
      "UTF-8 byte matching returns only the first matching line with its line number"
    );
    await rm(unicodePath);
    const found = await call("files.search", { path: root, query: "two" });
    assert.equal(found.matches[0].line, 2);
    const names = await call("files.search", {
      path: root,
      mode: "names",
      query: "text",
    });
    assert.equal(names.matches[0].path, path);
    await writeFile(join(root, "huge"), "x".repeat(1_000_010));
    const huge = await call("files.read", { path: join(root, "huge") });
    assert.equal(huge.status, "truncated");
    assert.equal(Buffer.byteLength(huge.content), 1_000_000);
    assert.ok(huge.cursor);
    const empty = join(data, "empty");
    await mkdir(empty);
    const denied = await operate(
      { id: "denied", operation: "files.list", args: { path: empty }, policy },
      {}
    );
    assert.equal(denied.error, "folder_access_denied");
    const deniedRead = await operate(
      {
        id: "denied-read",
        operation: "files.read",
        args: { path: empty },
        policy,
      },
      {}
    );
    assert.equal(
      deniedRead.error,
      "folder_access_denied",
      "reading a folder keeps the folder rules"
    );
    const folderRead = await call("files.read", { path: root, limit: 1 });
    assert.deepEqual(
      [folderRead.entries.length, folderRead.status, folderRead.content],
      [1, "partial", undefined],
      "reading a folder returns one page of its listing"
    );
    const folderEntries = [...folderRead.entries];
    let folderPage = folderRead;
    while (folderPage.cursor) {
      folderPage = await call("files.read", {
        path: root,
        cursor: folderPage.cursor,
      });
      folderEntries.push(...folderPage.entries);
    }
    const fullListing = await call("files.list", { path: root });
    assert.deepEqual(
      folderEntries
        .map((entry) => entry.path)
        .toSorted((a, b) => a.localeCompare(b)),
      fullListing.entries
        .map((entry) => entry.path)
        .toSorted((a, b) => a.localeCompare(b)),
      "folder read pages match files.list"
    );
    assert.ok(
      folderPage.skipped.some((s) => s.path === join(root, "escape")),
      "a link out of the allowed folder is skipped, as in files.list"
    );
    const realNow = Date.now;
    try {
      let ticks = 0;
      const base = realNow();
      Date.now = () => base + ticks++ * 200;
      const timed = await call("files.list", { path: root, timeoutMs: 100 });
      assert.equal(timed.status, "timed_out");
      assert.equal(timed.entries.length, 0);
      assert.ok(timed.cursor);
    } finally {
      Date.now = realNow;
    }
    const originalPath = process.env.PATH;
    vi.resetModules();
    const fallback = await import("../../src/helper/operations.ts");
    try {
      process.env.PATH = "";
      const reply = await fallback.operate(
        {
          id: crypto.randomUUID(),
          operation: "files.search",
          args: { path: root, query: "two" },
          policy,
        },
        {}
      );
      assert.equal(reply.result.engine, "node");
      assert.equal(reply.result.matches[0].line, 2);
    } finally {
      process.env.PATH = originalPath;
    }
    console.log("file coverage, paging, search and folder rules passed");
  } finally {
    for (const path of cleanup) {
      await rm(path, { recursive: true, force: true });
    }
  }
});

test("files.list glob requires paths relative to path", async () => {
  const { operations } = await import("../../src/shared/operations.ts");
  const list = operations["files.list"].schema;
  for (const glob of ["*.py", "src/*.ts", "**/*.pdf", "~draft*.md"]) {
    assert.equal(list.safeParse({ path: "~", glob }).success, true, glob);
  }
  for (const glob of [
    "/Users/x/proj/*.ts",
    "\\windows\\*.txt",
    "~",
    "~/proj/**/*.md",
    "~\\proj\\*.md",
    "C:\\work\\*.ts",
    "../secret/*",
    "src/../secret/*.ts",
  ]) {
    const parsed = list.safeParse({ path: "~", glob });
    assert.equal(parsed.success, false, glob);
    assert.match(parsed.error.issues[0].message, /relative to path/);
  }
});
