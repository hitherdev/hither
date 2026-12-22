import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { test, vi } from "vite-plus/test";

import { bundleTest } from "../support/rolldown.mjs";

test("browser import", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "hither-browser-test-"));
  process.env.HITHER_STATE_DIR = join(scratch, "state");
  // Output names stay flat so the test loads each module by a short name.
  const modules = {
    "browser-sources": "src/helper/browser/sources.ts",
    "browser-keys": "src/helper/browser/keys.ts",
    "browser-cookie-database": "src/helper/browser/cookie-database.ts",
    "browser-safari": "src/helper/browser/safari.ts",
    "browser-profiles": "src/helper/browser/profiles.ts",
    "browser-cdp": "src/helper/browser/cdp.ts",
    "browser-data": "src/helper/browser/data.ts",
    "browser-download": "src/helper/browser/download.ts",
    "daemon-browser": "src/helper/browser/browser.ts",
    operations: "src/shared/operations.ts",
  };
  let child;
  try {
    const loaders = {
      "browser-sources": async () =>
        await import("../../src/helper/browser/sources.ts"),
      "browser-keys": async () =>
        await import("../../src/helper/browser/keys.ts"),
      "browser-cookie-database": async () =>
        await import("../../src/helper/browser/cookie-database.ts"),
      "browser-safari": async () =>
        await import("../../src/helper/browser/safari.ts"),
      "browser-profiles": async () =>
        await import("../../src/helper/browser/profiles.ts"),
      "browser-cdp": async () =>
        await import("../../src/helper/browser/cdp.ts"),
      "browser-data": async () =>
        await import("../../src/helper/browser/data.ts"),
      "browser-download": async () =>
        await import("../../src/helper/browser/download.ts"),
      "daemon-browser": async () =>
        await import("../../src/helper/browser/browser.ts"),
      operations: async () => await import("../../src/shared/operations.ts"),
    };
    const load = async (name) => {
      const loader = loaders[name];
      if (!loader) {
        throw new Error(`Unknown module ${name}`);
      }
      return await loader();
    };
    const data = await load("browser-data");
    assert.deepEqual(
      data.chromiumBookmarks({
        roots: {
          bookmark_bar: {
            children: [
              { type: "url", url: "https://example.test", name: "Example" },
            ],
          },
        },
      }),
      [{ url: "https://example.test", title: "Example" }]
    );
    const places = new DatabaseSync(":memory:");
    places.exec(
      "create table moz_places(id integer,url text,title text,last_visit_date integer); create table moz_bookmarks(type integer,fk integer,title text); insert into moz_places values(1,'https://example.test','Example',1000000); insert into moz_bookmarks values(1,1,'Saved');"
    );
    assert.deepEqual(data.readFirefoxData(places), {
      history: [
        {
          url: "https://example.test",
          title: "Example",
          time: 11_644_473_601_000_000n,
        },
      ],
      bookmarks: [{ url: "https://example.test", title: "Saved" }],
    });
    places.close();
    const installer = await load("browser-download");
    const originalFetch = globalThis.fetch;
    let finishMetadata;
    let downloads = 0;
    globalThis.fetch = async () => {
      downloads++;
      return new Promise((resolve) => {
        finishMetadata = resolve;
      });
    };
    try {
      const concurrent = [1, 2].map(async () =>
        assert.rejects(
          installer.downloadBrowser("darwin"),
          /browser_download_metadata_failed/
        )
      );
      await vi.waitFor(() => assert.ok(finishMetadata));
      assert.equal(
        downloads,
        1,
        "concurrent calls share one background installation"
      );
      finishMetadata(new Response("unavailable", { status: 503 }));
      await Promise.all(concurrent);
      const retry = installer.downloadBrowser("darwin");
      await vi.waitFor(() => assert.equal(downloads, 2));
      finishMetadata(new Response("unavailable", { status: 503 }));
      await assert.rejects(retry, /browser_download_metadata_failed/);
    } finally {
      globalThis.fetch = originalFetch;
    }
    const sources = await load("browser-sources");
    const keys = await load("browser-keys");
    const database = await load("browser-cookie-database");
    const safari = await load("browser-safari");
    const profiles = await load("browser-profiles");
    const browser = await load("daemon-browser");
    const { validateOperation } = await load("operations");
    const context = {
      home: join(scratch, "home"),
      platform: "linux",
      env: { HITHER_BROWSER_EXECUTABLE: process.execPath },
    };

    for (const source of sources.browserSources) {
      for (const os of ["linux", "darwin", "win32"]) {
        const ctx = {
          home: join(scratch, os),
          platform: os,
          env: {
            APPDATA: join(scratch, "roaming"),
            LOCALAPPDATA: join(scratch, "local"),
          },
        };
        const root = sources.sourceRoots(source, ctx)[0];
        if (!root) {
          continue;
        }
        const relative =
          source.engine === "chromium"
            ? "Default/Network/Cookies"
            : source.engine === "firefox"
              ? "Profiles/test/cookies.sqlite"
              : "Cookies.binarycookies";
        const file = join(root, relative);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "fixture");
        assert.equal(
          (await sources.discoverProfiles(source, ctx))[0].database,
          file,
          `${source.id}/${os}`
        );
      }
    }

    assert.deepEqual(
      sources.parseFirefoxProfiles(
        "[Profile0]\nName=Test\nIsRelative=1\nPath=../escape",
        context.home
      ),
      []
    );
    assert.deepEqual(
      sources.parseFirefoxProfiles(
        "[Install1]\nDefault=Profiles/test",
        context.home
      ),
      []
    );
    assert.equal(
      sources.parseFirefoxProfiles(
        "[Profile0]\nName=Custom\nIsRelative=0\nPath=/tmp/custom",
        context.home
      )[0].directory,
      "/tmp/custom"
    );
    const chrome = sources.browserSources.find(
      (source) => source.id === "chrome"
    );
    const chromeRoot = sources.sourceRoots(chrome, context)[0];
    await mkdir(chromeRoot, { recursive: true });
    await writeFile(
      join(chromeRoot, "Local State"),
      JSON.stringify({
        profile: {
          info_cache: {
            "../escape": { name: "bad" },
            Default: { name: "Personal" },
          },
        },
      })
    );

    const ffSource = sources.browserSources.find(
      (source) => source.id === "firefox"
    );
    const ffRoot = sources.sourceRoots(ffSource, context)[0];
    const ffFile = join(ffRoot, "Profiles/test/cookies.sqlite");
    await mkdir(dirname(ffFile), { recursive: true });
    await writeFile(
      join(ffRoot, "profiles.ini"),
      "[Profile0]\nName=Personal\nIsRelative=1\nPath=Profiles/test\n"
    );
    const ff = new DatabaseSync(ffFile);
    ff.exec(
      "pragma user_version=16; create table moz_cookies(host text,name text,value text,path text,expiry integer,isSecure integer,isHttpOnly integer,sameSite integer,originAttributes text)"
    );
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const insert = ff.prepare(
      "insert into moz_cookies values(?,?,?,?,?,?,?,?,?)"
    );
    insert.run(
      "example.test",
      "session",
      "fixture-secret",
      "/",
      expiry * 1000,
      1,
      1,
      1,
      ""
    );
    insert.run(
      ".example.test",
      "domain",
      "shared",
      "/",
      expiry * 1000,
      1,
      0,
      2,
      ""
    );
    insert.run(
      "example.test",
      "container",
      "private",
      "/",
      expiry * 1000,
      1,
      1,
      1,
      "^userContextId=2"
    );
    insert.run(
      "example.test",
      "transient",
      "session-only",
      "/",
      0,
      1,
      1,
      1,
      ""
    );
    insert.run(
      "example.test",
      "partition",
      "partition-value",
      "/",
      expiry * 1000,
      1,
      1,
      0,
      "^userContextId=2&partitionKey=%28https%2Cother.test%29"
    );
    ff.close();
    const original = await readFile(ffFile);
    const read = await database.readCookieDatabase(
      ffFile,
      database.readFirefoxDatabase
    );
    assert.equal(read.skipped, 0);
    assert.equal(read.cookies.length, 5);
    assert.deepEqual(read.cookies[4].partitionKey, {
      topLevelSite: "https://other.test",
      hasCrossSiteAncestor: true,
    });
    assert.equal(read.cookies[0].domain, undefined);
    assert.equal(read.cookies[1].domain, ".example.test");
    assert.equal(read.cookies[0].expires, expiry);
    assert.deepEqual(
      await readFile(ffFile),
      original,
      "source cookie file is unchanged"
    );

    const edge = new DatabaseSync(":memory:");
    edge.exec(
      "pragma user_version=16; create table moz_cookies(host text,name text,value text,path text,expiry integer,isSecure integer,isHttpOnly integer,sameSite integer,originAttributes text,lastAccessed integer)"
    );
    const add = edge.prepare(
      "insert into moz_cookies values('example.test',?,?, '/',?,1,1,0,?,?)"
    );
    add.run("large", "large", 9_007_199_254_740_993n, "", 1);
    add.run("duplicate", "older", 0, "^userContextId=1", 10);
    add.run("duplicate", "newer", 0, "^userContextId=2", 20);
    add.run(
      "port",
      "cross",
      0,
      "^partitionKey=%28https%2Cother.test%2C8443%29",
      1
    );
    add.run("same", "same", 0, "^partitionKey=%28https%2Cexample.test%29", 1);
    add.run(
      "foreign",
      "foreign",
      0,
      "^partitionKey=%28https%2Cexample.test%2Cf%29",
      1
    );
    for (const attributes of [
      "^privateBrowsingId=1",
      "^firstPartyDomain=other.test",
      "^unknown=1",
    ]) {
      add.run("excluded", "excluded", 0, attributes, 1);
    }
    const edges = database.readFirefoxDatabase(edge);
    edge.close();
    assert.equal(
      edges.cookies.find((cookie) => cookie.name === "duplicate").value,
      "newer"
    );
    assert.equal(
      edges.cookies.filter((cookie) => cookie.name === "duplicate").length,
      1
    );
    assert.equal(
      edges.cookies.find((cookie) => cookie.name === "port").partitionKey
        .hasCrossSiteAncestor,
      true
    );
    assert.equal(
      edges.cookies.find((cookie) => cookie.name === "same").partitionKey
        .hasCrossSiteAncestor,
      false
    );
    assert.equal(
      edges.cookies.find((cookie) => cookie.name === "foreign").partitionKey
        .hasCrossSiteAncestor,
      true
    );
    assert.deepEqual(edges.skippedReasons, {
      unsupported_origin_attributes: 3,
      duplicate_container: 1,
    });
    assert.equal(edges.skipped, 4);

    for (const mode of ["delete", "wal"]) {
      const lockedDirectory = join(scratch, `locked-${mode}`);
      await mkdir(lockedDirectory);
      const lockedPath = join(lockedDirectory, "History");
      child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import {DatabaseSync} from 'node:sqlite';
        const db = new DatabaseSync(process.argv[1]);
        db.exec("pragma journal_mode=${mode}; pragma locking_mode=EXCLUSIVE; create table fixture(value text); insert into fixture values('retained'); create table urls(url text,title text,last_visit_time integer); insert into urls values('https://locked.test','Locked',13370000000000001);");
        process.send('locked');
        process.on('message', () => { db.close(); process.exit(0); });
      `,
          lockedPath,
        ],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] }
      );
      try {
        await once(child, "message");
        assert.throws(() => {
          const locked = new DatabaseSync(lockedPath, {
            readOnly: true,
            timeout: 10,
          });
          try {
            locked.prepare("select * from fixture").all();
          } finally {
            locked.close();
          }
        }, /locked/);
        assert.equal(
          await database.readCookieDatabase(
            lockedPath,
            (db) => db.prepare("select value from fixture").get().value
          ),
          "retained"
        );
        const lockedData = await data.readBrowserData(
          chrome,
          { directory: lockedDirectory },
          context.home
        );
        assert.equal(lockedData.history[0].time, 13_370_000_000_000_001n);
      } finally {
        const exited = once(child, "exit");
        child.send("release");
        await exited;
        child = undefined;
      }
    }

    const cbc = pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1");
    const host = ".example.test";
    function encrypted(value, domain = host, version = 24) {
      const encoder = createCipheriv("aes-128-cbc", cbc, Buffer.alloc(16, 32));
      const plain = Buffer.concat([
        ...(version >= 24
          ? [createHash("sha256").update(domain).digest()]
          : []),
        Buffer.from(value),
      ]);
      return Buffer.concat([
        Buffer.from("v10"),
        encoder.update(plain),
        encoder.final(),
      ]);
    }
    const encoded = encrypted("cookie-value");
    assert.equal(
      keys.decryptCookie(encoded, { v10: cbc }, host, 24, "linux"),
      "cookie-value"
    );
    assert.equal(
      keys.decryptCookie(encoded, { v10: cbc }, "other.test", 24, "linux"),
      null
    );
    assert.equal(
      keys.decryptCookie(
        Buffer.from("v20cannot-import"),
        { v10: cbc },
        host,
        24,
        "win32"
      ),
      null
    );
    assert.equal(
      keys.decryptCookie(
        Buffer.from("v99unknown"),
        { v10: cbc },
        host,
        24,
        "linux"
      ),
      null
    );
    const cFile = join(chromeRoot, "Default/Network/Cookies");
    await mkdir(dirname(cFile), { recursive: true });
    const cdb = new DatabaseSync(cFile);
    cdb.exec(
      "create table meta(key text,value text); insert into meta values('version','24'); create table cookies(host_key text,name text,value text,encrypted_value blob,path text,expires_utc integer,is_secure integer,is_httponly integer,samesite integer,top_frame_site_key text)"
    );
    const put = cdb.prepare("insert into cookies values(?,?,?,?,?,?,?,?,?,?)");
    const webkit = BigInt(expiry + 11_644_473_600) * 1_000_000n;
    put.run(host, "session", "", encoded, "/", webkit, 1, 1, 2, "");
    put.run(
      host,
      "partitioned",
      "",
      encoded,
      "/",
      webkit,
      1,
      1,
      2,
      "https://other.test"
    );
    put.run(
      host,
      "blocked",
      "",
      Buffer.from("v20blocked"),
      "/",
      webkit,
      1,
      1,
      2,
      ""
    );
    cdb.close();
    const historyDb = new DatabaseSync(join(chromeRoot, "Default/History"));
    historyDb.exec(
      "create table urls(url text,title text,last_visit_time integer); insert into urls values('https://history.test','History',13370000000000001); insert into urls values('https://null.test','No visit',null)"
    );
    historyDb.close();
    const history = await data.readBrowserData(
      chrome,
      (await sources.discoverProfiles(chrome, context))[0],
      context.home
    );
    assert.equal(history.history[0].time, 13_370_000_000_000_001n);
    const cr = await database.readCookieDatabase(cFile, (db) =>
      database.readChromiumDatabase(db, { v10: cbc }, "linux")
    );
    assert.equal(cr.cookies[0].value, "cookie-value");
    assert.equal(cr.cookies[0].expires, expiry);
    assert.equal(cr.skipped, 1);
    assert.deepEqual(cr.skippedReasons, { decryption_failed: 1 });
    assert.deepEqual(cr.cookies[1].partitionKey, {
      topLevelSite: "https://other.test",
      hasCrossSiteAncestor: true,
    });
    await writeFile(
      join(chromeRoot, "Local State"),
      JSON.stringify({ os_crypt: { app_bound_encrypted_key: "blocked" } })
    );
    await assert.rejects(
      () => keys.windowsKey(chromeRoot),
      /browser_app_bound_encryption/
    );

    const record = Buffer.alloc(56 + 50);
    const values = [".example.test", "sid", "/", "safari-secret"];
    let offset = 56;
    for (const [i, value] of values.entries()) {
      record.writeUInt32LE(offset, 16 + i * 4);
      offset += record.write(`${value}\0`, offset);
    }
    const cookie = record.subarray(0, offset);
    cookie.writeUInt32LE(cookie.length, 0);
    cookie.writeUInt32LE(5, 8);
    cookie.writeDoubleLE(expiry - 978_307_200, 40);
    const page = Buffer.alloc(16 + cookie.length);
    page.writeUInt32BE(256, 0);
    page.writeUInt32LE(1, 4);
    page.writeUInt32LE(16, 8);
    cookie.copy(page, 16);
    const jar = Buffer.alloc(12 + page.length);
    jar.write("cook");
    jar.writeUInt32BE(1, 4);
    jar.writeUInt32BE(page.length, 8);
    page.copy(jar, 12);
    assert.equal(safari.parseSafariCookies(jar)[0].value, "safari-secret");
    assert.equal(safari.parseSafariCookies(jar)[0].httpOnly, true);
    assert.throws(
      () => safari.parseSafariCookies(jar.subarray(0, -1)),
      /invalid/
    );
    const invalid = Buffer.from(jar);
    invalid.writeUInt32LE(4, 20);
    assert.throws(() => safari.parseSafariCookies(invalid), /invalid/);

    let opened = 0;
    const written = [];
    const openBrowser = async () => ({
      request: async (_method, args) => {
        written.push(...args.cookies);
      },
      close: async () => {},
      get child() {
        return;
      },
      exited: Promise.resolve(),
    });
    await assert.rejects(
      () =>
        profiles.importBrowserSession("firefox", "1", {
          context,
          approve: async () => false,
          openBrowser: async () => {
            opened++;
          },
        }),
      /denied/
    );
    assert.equal(opened, 0);
    const blankCall = browser.BrowserMcp.prototype.call;
    browser.BrowserMcp.prototype.call = async function call() {
      return this.name;
    };
    try {
      assert.equal(
        await browser.callBrowser({ name: "tools/list" }),
        "chrome",
        "no default copy uses the blank managed browser"
      );
    } finally {
      browser.BrowserMcp.prototype.call = blankCall;
    }
    const cookieBackup = await readFile(ffFile);
    try {
      const rejected = new DatabaseSync(ffFile);
      rejected.exec(
        "delete from moz_cookies; insert into moz_cookies values('example.test','insecure','synthetic','/',0,0,0,0,'')"
      );
      rejected.close();
      const writesBefore = written.length;
      await assert.rejects(
        () =>
          profiles.importBrowserSession("firefox", "1", {
            context,
            approve: async () => true,
            openBrowser,
          }),
        (error) => {
          assert.match(error.message, /browser_import_empty.*cookie_rejected/);
          assert.deepEqual(error.skippedReasons, { cookie_rejected: 1 });
          return true;
        }
      );
      assert.equal(
        written.length,
        writesBefore,
        "insecure SameSite=None never reaches CDP"
      );
      const excluded = new DatabaseSync(ffFile);
      excluded.exec(
        "update moz_cookies set originAttributes='^privateBrowsingId=1'"
      );
      excluded.close();
      await assert.rejects(
        () =>
          profiles.importBrowserSession("firefox", "1", {
            context,
            approve: async () => true,
            openBrowser,
          }),
        (error) => {
          assert.match(
            error.message,
            /browser_import_empty.*unsupported_origin_attributes/
          );
          assert.deepEqual(error.skippedReasons, {
            unsupported_origin_attributes: 1,
          });
          return true;
        }
      );
    } finally {
      await writeFile(ffFile, cookieBackup);
    }
    const imported = await profiles.importBrowserSession("firefox", "1", {
      context,
      approve: async () => true,
      openBrowser,
    });
    assert.equal(
      await profiles.selectedProfile(),
      undefined,
      "CLI copies do not change the default"
    );
    const refreshed = await profiles.importBrowserSession("firefox", "1", {
      context,
      approve: async () => true,
      openBrowser,
      select: true,
      replaceId: imported.id,
    });
    assert.equal(
      refreshed.id,
      imported.id,
      "refresh preserves the profile UUID"
    );
    const sourceIdentity = (await profiles.readImportedProfile(imported.id))
      .sourceProfile;
    assert.equal(
      sourceIdentity,
      dirname(ffFile),
      "stored refresh identity is the source directory"
    );
    const previousIni = await readFile(join(ffRoot, "profiles.ini"));
    const addedProfile = join(ffRoot, "Profiles/added");
    await mkdir(addedProfile);
    await writeFile(
      join(addedProfile, "cookies.sqlite"),
      "not the selected store"
    );
    await writeFile(
      join(ffRoot, "profiles.ini"),
      `[Profile0]\nName=Added\nIsRelative=1\nPath=Profiles/added\n${previousIni.toString().replace("[Profile0]", "[Profile1]")}`
    );
    try {
      const afterReorder = await profiles.importBrowserSession(
        "firefox",
        undefined,
        {
          context,
          approve: async () => true,
          openBrowser,
          select: true,
          replaceId: imported.id,
          sourceDirectory: sourceIdentity,
        }
      );
      assert.equal(
        afterReorder.id,
        imported.id,
        "refresh keeps UUID after source ordering changes"
      );
      assert.equal(
        (await profiles.readImportedProfile(imported.id)).sourceProfile,
        sourceIdentity,
        "refresh retains the chosen source after adding another profile"
      );
    } finally {
      await writeFile(join(ffRoot, "profiles.ini"), previousIni);
      await rm(addedProfile, { recursive: true });
    }

    assert.equal(
      (await profiles.selectedProfile()).id,
      imported.id,
      "tray copy becomes the default"
    );
    await assert.rejects(
      () =>
        profiles.importBrowserSession("firefox", "1", {
          context,
          approve: async () => false,
          openBrowser,
          select: true,
          replaceId: imported.id,
        }),
      /denied/
    );
    assert.equal(
      (await profiles.selectedProfile()).id,
      imported.id,
      "cancel preserves the previous default"
    );
    await assert.rejects(
      () =>
        profiles.importBrowserSession("firefox", "1", {
          context,
          approve: async () => true,
          openBrowser: async () => {
            throw new Error("fixture import failed");
          },
          select: true,
          replaceId: imported.id,
        }),
      /fixture import failed/
    );
    assert.equal(
      (await profiles.selectedProfile()).id,
      imported.id,
      "failed refresh preserves the working default"
    );
    const originalCall = browser.BrowserMcp.prototype.call;
    browser.BrowserMcp.prototype.call = async function call() {
      return this.name;
    };
    try {
      const selected = await browser.callBrowser({ name: "tools/list" });
      assert.equal(
        selected.directory,
        join(profiles.profileDirectory(imported.id), "data"),
        "omitted profile selects the default copy"
      );
      const explicit = await browser.callBrowser({
        name: "tools/list",
        profile: imported.id,
      });
      assert.deepEqual(
        explicit,
        selected,
        "explicit UUID still selects its copy"
      );
    } finally {
      browser.BrowserMcp.prototype.call = originalCall;
    }
    assert.equal(imported.imported, 5);
    assert.equal(imported.skipped, 0);
    assert.equal(written[0].value, "fixture-secret");
    assert.equal(
      (await stat(profiles.profileDirectory(imported.id))).mode & 0o777,
      0o700
    );
    const metadata = await readFile(
      join(profiles.profileDirectory(imported.id), "profile.json"),
      "utf-8"
    );
    assert.ok(!metadata.includes("fixture-secret"));
    assert.equal((await profiles.listImportedProfiles()).length, 1);
    assert.deepEqual(await browser.callBrowser({ name: "profiles/list" }), {
      profiles: await profiles.listImportedProfiles(),
    });
    assert.throws(
      () => profiles.profileDirectory("../escape"),
      /invalid_browser_profile/
    );
    await assert.rejects(
      () =>
        profiles.importBrowserSession("firefox", "../escape", {
          context,
          approve: async () => true,
        }),
      /source_profile_required/
    );
    await assert.rejects(
      () => profiles.importBrowserSession("missing", undefined, { context }),
      /unknown_browser/
    );
    await assert.rejects(
      () =>
        profiles.importBrowserSession("firefox", "1", {
          context,
          approve: async () => true,
          openBrowser: async () => {
            throw new Error("fixture_start_failed");
          },
        }),
      /fixture_start_failed/
    );
    assert.equal(
      (await profiles.listImportedProfiles()).length,
      1,
      "failed import is cleaned up"
    );
    await symlink(
      `${hostname()}-${process.pid}`,
      join(chromeRoot, "SingletonLock")
    );
    await rm(join(chromeRoot, "Default/History"));
    const openSourceImport = await profiles.importBrowserSession(
      "chrome",
      "1",
      {
        context,
        approve: async () => true,
        openBrowser,
      }
    );
    await profiles.removeImportedProfile(openSourceImport.id, async () => true);
    validateOperation("browser.call", {
      profile: imported.id,
      name: "tools/list",
    });
    assert.throws(
      () =>
        validateOperation("browser.call", {
          profile: imported.id,
          browser: "chrome",
          name: "tools/list",
        }),
      /invalid_operation_arguments/
    );

    await assert.rejects(
      () => profiles.removeImportedProfile(imported.id, async () => false),
      /removal_denied/
    );
    await profiles.removeImportedProfile(imported.id, async () => true);
    assert.deepEqual(await profiles.listImportedProfiles(), []);

    let launches = 0;
    const fakeMcp = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const message=JSON.parse(line);if(message.id!==undefined)console.log(JSON.stringify({id:message.id,result:{tools:[{name:"example",description:"First sentence. More details.",inputSchema:{type:"object",required:["url"],properties:{url:{type:"string"}}}}]}}));});`;
    const noTtyScript = `
    import {spawn} from 'node:child_process';
    import {once} from 'node:events';
    import assert from 'node:assert/strict';
    const {BrowserMcp} = await import(${JSON.stringify(join(scratch, "daemon-browser.js"))});
    assert(!process.stdin.isTTY);
    let tool;
    const mcp = new BrowserMcp({directory: ${JSON.stringify(join(scratch, "no-tty"))}, executable: process.execPath}, () => {
      tool = spawn(process.execPath, ['-e', ${JSON.stringify(fakeMcp)}], {stdio: ['pipe','pipe','pipe']});
      return tool;
    });
    await mcp.call('tools/list', {});
    const closed = once(tool, 'exit'); tool.kill(); await closed;
  `;
    await bundleTest(
      {
        input: { "daemon-browser": modules["daemon-browser"] },
        platform: "node",
        transform: { target: "node26" },
      },
      {
        dir: scratch,
        format: "es",
        banner:
          "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      }
    );
    const noTty = spawn(
      process.execPath,
      ["--input-type=module", "-e", noTtyScript],
      {
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        // npm test stages the release's tools here.
        env: {
          ...process.env,
          HITHER_TOOLS_DIR: resolve(
            "dist/tools",
            `${process.platform}-${process.arch}`
          ),
        },
      }
    );
    let noTtyErrors = "";
    noTty.stdout.resume();
    noTty.stderr.on("data", (chunk) => {
      noTtyErrors += chunk;
    });
    assert.equal((await once(noTty, "exit"))[0], 0, noTtyErrors);
    const mcp = new browser.BrowserMcp(
      {
        directory: join(scratch, "managed-data"),
        executable: process.execPath,
      },
      (_command, args) => {
        launches++;
        assert.ok(args.includes("--user-data-dir"));
        assert.ok(args.includes("--executablePath"));
        assert.ok(args.includes("--chromeArg=--restore-last-session"));
        assert.ok(!args.includes("--autoConnect"));
        assert.ok(
          args.includes(
            "--chromeArg=--disable-blink-features=AutomationControlled"
          )
        );
        assert.ok(
          args.includes("--ignoreDefaultChromeArg=--enable-automation")
        );
        child = spawn(process.execPath, ["-e", fakeMcp], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        return child;
      }
    );
    await Promise.all([mcp.call("tools/list", {}), mcp.call("tools/list", {})]);
    const compact = await mcp.call("tools/list", {});
    assert.deepEqual(
      compact.tools[0],
      { name: "example", description: "First sentence.", required: ["url"] },
      "discovery omits full schemas and later sentences"
    );
    const described = await mcp.call("tools/describe", { name: "example" });
    assert.equal(
      described.inputSchema.properties.url.type,
      "string",
      "describe returns the complete schema"
    );
    assert.equal(launches, 1, "concurrent calls must share initialization");
    await mcp.stop();
    child = undefined;

    const bundled = new browser.BrowserMcp(
      {
        directory: join(scratch, "bundled-browser"),
        executable: process.execPath,
      },
      (command, args, options) => {
        child = spawn(command, args, options);
        return child;
      }
    );
    try {
      const list = await bundled.call("tools/list", {});
      assert.ok(
        list.tools.length > 0,
        "bundled browser server exposes its tools"
      );
      assert.ok(
        Buffer.byteLength(JSON.stringify(list)) < 6144,
        "bundled browser discovery stays under 6 KB"
      );
      const full = await bundled.call("tools/describe", {
        name: list.tools[0].name,
      });
      assert.ok(
        full.inputSchema.properties,
        "bundled tool schema is available on demand"
      );
    } finally {
      await bundled.stop();
      child = undefined;
    }
    const fakeCdp = `let buffer='';const fs=require('node:fs');const reader=fs.createReadStream(null,{fd:3});const writer=fs.createWriteStream(null,{fd:4});reader.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\0'))>=0){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);writer.write(JSON.stringify({id:message.id,result:{ok:true}})+'\\0');if(message.method==='Browser.close')setImmediate(()=>process.exit(0));}});`;
    child = spawn(process.execPath, ["-e", fakeCdp], {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    });
    const { CookieBrowser } = await load("browser-cdp");
    const cdp = new CookieBrowser(child);
    assert.deepEqual(await cdp.request("Browser.getVersion"), { ok: true });
    await cdp.close();
    child = undefined;
    if (process.env.HITHER_TEST_BROWSER) {
      const { openCookieBrowser } = await load("browser-cdp");
      const liveContext = {
        ...context,
        env: { HITHER_BROWSER_EXECUTABLE: process.env.HITHER_TEST_BROWSER },
      };
      const imported = await profiles.importBrowserSession("firefox", "1", {
        context: liveContext,
        approve: async () => true,
      });
      const directory = join(profiles.profileDirectory(imported.id), "data");
      const live = await openCookieBrowser(
        process.env.HITHER_TEST_BROWSER,
        directory
      );
      try {
        const { cookies } = await live.request("Storage.getCookies");
        const session = cookies.find((cookie) => cookie.name === "session");
        assert.equal(session.value, "fixture-secret");
        assert.equal(session.httpOnly, true);
        assert.equal(
          cookies.find((cookie) => cookie.name === "container").value,
          "private"
        );
        assert.equal(
          cookies.find((cookie) => cookie.name === "partition").partitionKey
            .topLevelSite,
          "https://other.test"
        );
        assert.equal(session.domain, "example.test");
        assert.equal(
          cookies.find((cookie) => cookie.name === "transient").value,
          "session-only"
        );
        assert.equal(
          cookies.find((cookie) => cookie.name === "domain").domain,
          ".example.test"
        );
      } finally {
        await live.close();
      }
      const historyData = {
        history: [
          {
            url: "https://history.test/",
            title: "Imported history",
            time: 13_370_000_000_000_000,
          },
        ],
        bookmarks: [],
      };
      for (const empty of [false, true]) {
        const destination = join(scratch, `history-${empty}`);
        if (empty) {
          await mkdir(join(destination, "Default"), { recursive: true });
          new DatabaseSync(join(destination, "Default/History")).close();
        }
        await data.saveBrowserData(
          destination,
          historyData,
          process.env.HITHER_TEST_BROWSER
        );
        const historyBrowser = await openCookieBrowser(
          process.env.HITHER_TEST_BROWSER,
          destination
        );
        await historyBrowser.close();
        const db = new DatabaseSync(join(destination, "Default/History"), {
          readOnly: true,
        });
        try {
          assert.equal(
            db
              .prepare(
                "select u.title from visits v join urls u on u.id=v.url where u.url=?"
              )
              .get("https://history.test/").title,
            "Imported history"
          );
        } finally {
          db.close();
        }
      }
      process.env.HITHER_BROWSER_HEADLESS = "1";
      const { createServer } = await import("node:http");
      const server = createServer((_request, response) =>
        response.end("<!doctype html><title>Local browser fixture</title>")
      );
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const managed = new browser.BrowserMcp(
        {
          directory: join(scratch, "integration-browser"),
          executable: process.env.HITHER_TEST_BROWSER,
        },
        (command, args, options) => {
          child = spawn(command, args, options);
          return child;
        }
      );
      try {
        await managed.call("new_page", {
          url: `http://127.0.0.1:${server.address().port}`,
        });
        const pages = await managed.call("list_pages", {});
        const pageText = pages.content
          .map((item) => item.text ?? "")
          .join("\n");
        const pageIds = [...pageText.matchAll(/^(\d+):/gm)];
        assert.ok(pageIds.length, pageText);
        // Tools act on the selected page; the helper turns off page routing.
        await managed.call("select_page", {
          pageId: Number(pageIds.at(-1)[1]),
        });
        const result = await managed.call("evaluate_script", {
          function:
            "() => ({webdriver: navigator.webdriver, ua: navigator.userAgent})",
        });
        assert.ok(!result.isError, JSON.stringify(result));
        const output = JSON.stringify(result);
        assert.match(output, /webdriver.*false/);
        assert.ok(!output.includes("HeadlessChrome"));
      } finally {
        server.close();
        delete process.env.HITHER_BROWSER_HEADLESS;
        if (child && child.exitCode === null) {
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }
        child = undefined;
      }
      console.log(
        "PASS: real Chromium import, clean shutdown, restart, and retained HttpOnly/host-only cookie scope"
      );
    }
    console.log(
      "PASS: browser discovery on three platforms; Firefox/Zen containers and expiry; Chromium encryption, binding, partitions and Windows restrictions; Safari parsing; local consent, private profiles, failed-import cleanup; profile API; CDP pipe lifecycle"
    );
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(scratch, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});
