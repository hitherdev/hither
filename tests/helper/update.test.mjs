import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { validateArchiveListing } from "../../src/helper/update.ts";

// Real tar listings: an update unpacks only plain files and folders inside
// its own staging folder.
test("release archives with links or escaping paths are refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-archive-"));
  const listing = (archive) => [
    execFileSync("tar", ["-tvzf", archive], { encoding: "utf-8" }),
    execFileSync("tar", ["-tzf", archive], { encoding: "utf-8" }),
  ];
  try {
    const release = join(directory, "release");
    await mkdir(join(release, "tools"), { recursive: true });
    await writeFile(join(release, "hither"), "binary");
    await writeFile(join(release, "tools/tool.js"), "tool");
    const good = join(directory, "good.tar.gz");
    execFileSync("tar", ["-czf", good, "-C", release, "."]);
    validateArchiveListing(...listing(good));

    await symlink("/etc/passwd", join(release, "tools/link"));
    const linked = join(directory, "linked.tar.gz");
    execFileSync("tar", ["-czf", linked, "-C", release, "."]);
    assert.throws(
      () => validateArchiveListing(...listing(linked)),
      /unsafe_release_archive/
    );

    const escaping = join(directory, "escaping.tar.gz");
    execFileSync("tar", [
      "-czf",
      escaping,
      "-C",
      release,
      "--transform",
      "s,^./hither,../hither,",
      "./hither",
    ]);
    assert.throws(
      () => validateArchiveListing(...listing(escaping)),
      /unsafe_release_archive/
    );
    assert.throws(
      () => validateArchiveListing("", ""),
      /unsafe_release_archive/,
      "an empty archive is not a release"
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
