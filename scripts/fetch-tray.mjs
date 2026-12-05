// Downloads trayjs's prebuilt tray binaries (Apache-2.0, by Pavel Feldman) for
// every platform the helper supports, verified against pinned npm integrity
// hashes, and places them in dist/public/tray/<platform>-<arch>/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const version = "0.0.10";
const pinned = {
  "darwin-arm64":
    "sha512-XDoD9AF/gR2PXXI3u+d+vh5aYxPQ4bBJ3vnc+DPK3Sr57mv3ABTyl0pHjShMU21rHH7KFeaRPmvTTsrxU9JBmA==",
  "darwin-x64":
    "sha512-CI72A1wWZ3CNhxAut509j7+DpbAsCwUghDXL8cQN5pJR0Nl3teDl+g/Q7f+BoouSxKUuNMZcS3kLcN35K9FMpQ==",
  "linux-x64":
    "sha512-y4a3xcPFKXHVYxhd7oKkd28AVgWQv7HfG5jWQUVmpMIvIQFlHsR5XHeFpYhemR274a+GojmuSUy6efCfMqeUmQ==",
  "linux-arm64":
    "sha512-Z/isxcicb+uaLPMshl5nMQvSHaqzCMmgt0BgWkfZchZ46CW/4Xk3MJt2m9fOlU/PxjN0AyZRroPE54m1rkPq1g==",
  "win32-x64":
    "sha512-hSzTOqYHXkARCfcyr7eHiJUrl+5RqTp0ZW44aatKZ5/vVSGuHSVMWN5ZteM8b/UiKPakTJLksENP10+gjkRBMg==",
  "win32-arm64":
    "sha512-K/ejQGpbx2g5XTfssxROJxrfVMCPbuWkX00ntH2uvplboFbce7sobfbv9w5L55q6Scp2nIMbgPdUc8+vR0L3xg==",
};
const cache = join("node_modules", ".cache", "hither-tray", version);

async function tarball(key) {
  const file = join(cache, `${key}.tgz`);
  if (!existsSync(file)) {
    const url = `https://registry.npmjs.org/@trayjs/${key}/-/${key}-${version}.tgz`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`tray download failed: ${url}`);
    }
    await mkdir(cache, { recursive: true });
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }
  const bytes = await readFile(file);
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (integrity !== pinned[key]) {
    await rm(file, { force: true });
    throw new Error(`tray integrity mismatch for ${key}`);
  }
  return file;
}

export async function fetchTray(output = "dist/public/tray") {
  const checksums = {};
  for (const key of Object.keys(pinned)) {
    const work = await mkdtemp(join(tmpdir(), "hither-tray-"));
    try {
      execFileSync("tar", ["-xzf", await tarball(key), "-C", work]);
      const name = key.startsWith("win32") ? "tray.exe" : "tray";
      await mkdir(join(output, key), { recursive: true });
      const target = join(output, key, name);
      await copyFile(join(work, "package", "bin", name), target);
      checksums[key] = createHash("sha256")
        .update(await readFile(target))
        .digest("hex");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  return checksums;
}
