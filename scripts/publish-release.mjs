// Usage: node scripts/publish-release.mjs BUCKET [DIRECTORY=dist/release]
// HITHER_RELEASE_PRIVATE_KEY_FILE names the PKCS#8 Ed25519 key whose public half
// is built into the helpers. A release may skip Intel Macs, which then keep the
// last one built for them.
import { execFileSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  downloadKey,
  downloadType,
  latestKey,
  latestPath,
} from "../src/shared/release.ts";

const archivePattern =
  /^(?:hither-((?:linux|win32)-(?:arm64|x64))\.tar\.gz|Hither-mac-(arm64|x64)\.zip)$/;

/** The release.json inside an archive, read without unpacking it. */
function archivedRelease(path, file) {
  const text = file.endsWith(".zip")
    ? execFileSync("unzip", [
        "-p",
        path,
        "Hither.app/Contents/Resources/release.json",
      ])
    : execFileSync("tar", ["-xzOf", path, "./release.json"]);
  return JSON.parse(text.toString());
}

/**
 * Builds latest.json for the archives in a directory. Every archive must
 * carry the same version and origin, and its own target. Targets without an
 * archive keep their entry from `previous`, the signed latest.json so far.
 */
export async function signedLatest(directory, privateKey, previous) {
  const targets = {};
  let release;
  for (const file of (await readdir(directory)).toSorted()) {
    const match = archivePattern.exec(file);
    if (!match) {
      continue;
    }
    const target = match[1] ?? `darwin-${match[2]}`;
    const path = join(directory, file);
    const info = archivedRelease(path, file);
    if (
      info.target !== target ||
      (release &&
        (release.version !== info.version || release.origin !== info.origin))
    ) {
      throw new Error(`release_metadata_mismatch: ${file}`);
    }
    release = info;
    const bytes = await readFile(path);
    targets[target] = {
      file,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    };
    if (target.startsWith("darwin-")) {
      const installer = file.replace(/\.zip$/, ".dmg");
      if (!existsSync(join(directory, installer))) {
        throw new Error(`Missing disk image: ${installer}`);
      }
      targets[target].installer = installer;
    }
  }
  if (!release) {
    throw new Error("No release archives found");
  }
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("The release key must be Ed25519");
  }
  const carried = {};
  if (previous) {
    const { manifest: text, signature } = JSON.parse(previous);
    const trusted = verify(
      null,
      Buffer.from(text),
      createPublicKey(key),
      Buffer.from(signature, "base64")
    );
    const last = JSON.parse(text);
    if (!trusted || last.origin !== release.origin) {
      throw new Error("previous_release_untrusted");
    }
    for (const [target, artifact] of Object.entries(last.targets)) {
      if (!targets[target]) {
        carried[target] = { version: last.version, ...artifact };
      }
    }
  }
  const manifest = JSON.stringify({
    version: release.version,
    origin: release.origin,
    targets: { ...targets, ...carried },
  });
  return {
    version: release.version,
    origin: release.origin,
    targets,
    carried,
    latest: JSON.stringify({
      manifest,
      signature: sign(null, Buffer.from(manifest), key).toString("base64"),
    }),
  };
}

function r2(bucket, command, options = {}) {
  return execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url)),
      "r2",
      "objects",
      ...command,
      "--bucket-name",
      bucket,
    ],
    { stdio: "inherit", ...options }
  );
}

function put(bucket, key, file, contentType) {
  r2(bucket, ["put", key, "--file", file, "--content-type", contentType]);
}

/** Whether the bucket holds this exact key. Throws when it cannot tell. */
function published(bucket, key) {
  const objects = JSON.parse(
    r2(bucket, ["list", "--prefix", key], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "inherit"],
    })
  );
  return objects.some((object) => object.key === key);
}

async function publish(bucket, directory) {
  const keyFile = process.env.HITHER_RELEASE_PRIVATE_KEY_FILE;
  if (!keyFile) {
    throw new Error("Set HITHER_RELEASE_PRIVATE_KEY_FILE to the release key");
  }
  const privateKey = await readFile(keyFile, "utf-8");
  const { origin } = await signedLatest(directory, privateKey);
  const live = await fetch(`${origin}${latestPath}`, { cache: "no-store" });
  if (!live.ok && live.status !== 404) {
    throw new Error(`release_manifest_unavailable: ${live.status}`);
  }
  const { version, targets, carried, latest } = await signedLatest(
    directory,
    privateKey,
    live.ok ? await live.text() : undefined
  );
  for (const [target, artifact] of Object.entries(carried)) {
    if (target !== "darwin-x64") {
      throw new Error(`Missing archive for ${target}`);
    }
    console.log(`${target} stays on ${artifact.version}`);
  }
  const files = Object.values(targets).flatMap(({ file, installer }) =>
    installer ? [file, installer] : [file]
  );
  for (const file of files) {
    const key = downloadKey(version, file);
    // Refuse to replace an immutable release.
    if (published(bucket, key)) {
      throw new Error(`release_already_exists: ${key}`);
    }
    put(bucket, key, join(directory, file), downloadType(file));
  }
  const manifest = join(directory, "latest.json");
  await writeFile(manifest, latest);
  // Publication is last, after every immutable archive exists.
  put(bucket, latestKey, manifest, "application/json");
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  const [bucket, directory = "dist/release"] = process.argv.slice(2);
  if (!bucket || !/^[a-z0-9-]+$/.test(bucket)) {
    throw new Error("Usage: publish-release.mjs BUCKET [DIRECTORY]");
  }
  await publish(bucket, directory);
}
